// UEFA source adapter. Reads the public JSON feeds uefa.com itself uses
// (match.uefa.com, standings.uefa.com). These are not a published API and can
// change without notice, so every response is validated with zod: on a
// mismatch the adapter throws SourceValidationError and the calling job writes
// nothing for that run. All UEFA → Cupmaster field mapping lives in this file.

import { z } from 'zod';
import {
  SourceValidationError,
  type CompetitionSource,
  type FinalStatus,
  type LiveStatus,
  type SourceMatch,
  type SourceStanding,
  type SourceTeam,
} from './types.ts';

const MATCHES_URL = 'https://match.uefa.com/v5/matches';
const STANDINGS_URL = 'https://standings.uefa.com/v1/standings';

// A normal browser User-Agent; the feeds serve uefa.com's own pages.
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const PAGE_SIZE = 100; // the full season feed is ~25 KB per match
const IDS_PER_REQUEST = 40;
const REQUEST_TIMEOUT_MS = 30_000;

// ---------------------------------------------------------------------------
// Response schemas (only the fields we read)
// ---------------------------------------------------------------------------

const enText = z.object({ EN: z.string().optional() }).loose().optional();

const teamSchema = z
  .object({
    id: z.string(),
    internationalName: z.string().optional(),
    teamCode: z.string().optional(),
    countryCode: z.string().optional(),
    logoUrl: z.string().optional(),
    mediumLogoUrl: z.string().optional(),
    bigLogoUrl: z.string().optional(),
    isPlaceHolder: z.boolean().optional(),
    translations: z.object({ displayOfficialName: enText }).loose().optional(),
  })
  .loose();

const homeAway = z.object({ home: z.number().int().min(0), away: z.number().int().min(0) });

const matchSchema = z
  .object({
    id: z.string(),
    status: z.string(), // UPCOMING | LIVE | FINISHED | ...
    phase: z.string().optional(), // live phase (FIRST_HALF, HALF_TIME_BREAK, ...)
    competitionPhase: z.string().optional(), // QUALIFYING | TOURNAMENT
    type: z.string().optional(), // GROUP_STAGE | FIRST_LEG | SECOND_LEG | SINGLE
    kickOffTime: z.object({ dateTime: z.string() }),
    round: z.object({
      mode: z.string(), // GROUP | KNOCK_OUT | FINAL
      metaData: z.object({ name: z.string() }),
    }),
    matchday: z
      .object({ sequenceNumber: z.string().optional(), longName: z.string().optional() })
      .optional(),
    leg: z.object({ number: z.number().int() }).nullish(),
    relatedMatches: z.array(z.object({ id: z.string() })).optional(),
    homeTeam: teamSchema.nullish(),
    awayTeam: teamSchema.nullish(),
    stadium: z
      .object({
        translations: z.object({ name: enText }).loose().optional(),
        city: z.object({ translations: z.object({ name: enText }).loose().optional() }).optional(),
      })
      .optional(),
    score: z
      .object({
        total: homeAway.optional(),
        regular: homeAway.optional(),
        penalty: homeAway.optional(),
      })
      .optional(),
    winner: z
      .object({
        match: z.object({ reason: z.string().optional() }).optional(),
        aggregate: z.object({ reason: z.string().optional() }).optional(),
      })
      .optional(),
  })
  .loose();

type UefaMatch = z.infer<typeof matchSchema>;
type UefaTeam = z.infer<typeof teamSchema>;

const standingsSchema = z.array(
  z.object({
    group: z.object({ metaData: z.object({ groupName: z.string() }).optional() }).optional(),
    round: z.object({ phase: z.string().optional() }).optional(),
    items: z.array(
      z.object({
        team: teamSchema,
        rank: z.number().int().min(1),
        played: z.number().int().min(0),
        won: z.number().int().min(0),
        drawn: z.number().int().min(0),
        lost: z.number().int().min(0),
        goalsFor: z.number().int().min(0),
        goalsAgainst: z.number().int().min(0),
        goalDifference: z.number().int(),
        points: z.number().int().min(0),
      })
    ),
  })
);

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

async function getJson(url: URL): Promise<unknown> {
  const res = await fetch(url, {
    headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`GET ${url.host}${url.pathname} -> HTTP ${String(res.status)}`);
  }
  return res.json();
}

function parseOrThrow<T>(schema: z.ZodType<T>, data: unknown, endpoint: string): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue ? `${issue.path.join('.')}: ${issue.message}` : 'unknown';
    throw new SourceValidationError('uefa', endpoint, where);
  }
  return parsed.data;
}

// ---------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------

function mapTeam(t: UefaTeam | null | undefined): SourceTeam | null {
  if (!t || t.isPlaceHolder === true) return null;
  const id = Number(t.id);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2_147_483_647) return null;
  const official = t.translations?.displayOfficialName?.EN;
  let name = (t.internationalName ?? official ?? '').trim();
  if (name.length < 3) name = (official ?? name).trim().padEnd(3, ' ');
  return {
    sourceTeamId: id,
    name: name.slice(0, 50),
    code: (t.teamCode ?? t.countryCode ?? name.slice(0, 3)).toUpperCase(),
    logoUrl: t.mediumLogoUrl ?? t.logoUrl ?? t.bigLogoUrl ?? null,
  };
}

function liveStatusFromPhase(phase: string | undefined): LiveStatus {
  const p = (phase ?? '').toUpperCase();
  if (p.includes('PENALT')) return 'P';
  if (p.includes('EXTRA')) return 'ET';
  if (p.includes('HALF_TIME') || p === 'HT') return 'HT';
  if (p.includes('SECOND')) return '2H';
  // FIRST_HALF, or an unknown live phase: the match is live either way.
  return '1H';
}

function mapMatch(m: UefaMatch): SourceMatch {
  const mode = m.round.mode.toUpperCase();
  const roundType: SourceMatch['roundType'] = mode === 'GROUP' ? 'league' : 'knockout';
  const leg: 1 | 2 | null = m.type === 'FIRST_LEG' ? 1 : m.type === 'SECOND_LEG' ? 2 : null;
  const matchdayNumber =
    roundType === 'league' && m.matchday?.sequenceNumber ? Number(m.matchday.sequenceNumber) : null;
  const matchday =
    matchdayNumber !== null && Number.isInteger(matchdayNumber) ? matchdayNumber : null;
  const round =
    roundType === 'league' && matchday !== null
      ? `${m.round.metaData.name} - Matchday ${String(matchday)}`
      : m.round.metaData.name;

  const team1 = mapTeam(m.homeTeam);
  const team2 = mapTeam(m.awayTeam);
  const total = m.score?.total;
  const status = m.status.toUpperCase();

  let live: SourceMatch['live'] = null;
  let final: SourceMatch['final'] = null;

  if (status === 'LIVE') {
    live = {
      status: liveStatusFromPhase(m.phase),
      team1: total?.home ?? 0,
      team2: total?.away ?? 0,
    };
  } else if (status === 'FINISHED' && total) {
    live = { status: 'FT', team1: total.home, team2: total.away };
    // Only a second leg or the final can go to extra time and penalties. UEFA
    // repeats tie data (aggregate reason, shootout) on both legs, so a league
    // match or first leg is always FT.
    const decidingMatch = leg === 2 || (roundType === 'knockout' && leg === null);
    let finalStatus: FinalStatus = 'FT';
    let team1Penalty: number | null = null;
    let team2Penalty: number | null = null;
    if (decidingMatch) {
      const reason = leg === 2 ? m.winner?.aggregate?.reason : m.winner?.match?.reason;
      const regular = m.score?.regular;
      const penalty = m.score?.penalty;
      if (penalty) {
        finalStatus = 'PEN';
        team1Penalty = penalty.home;
        team2Penalty = penalty.away;
      } else if (
        reason === 'WIN_ON_EXTRA_TIME' ||
        (regular !== undefined && (regular.home !== total.home || regular.away !== total.away))
      ) {
        finalStatus = 'AET';
      }
    }
    final = {
      status: finalStatus,
      team1: total.home,
      team2: total.away,
      team1Penalty,
      team2Penalty,
    };
  } else if (status === 'UPCOMING') {
    live = null;
  }

  return {
    sourceMatchId: m.id,
    kickoff: new Date(m.kickOffTime.dateTime).toISOString(),
    roundType,
    round,
    matchday,
    leg,
    firstLegSourceMatchId: leg === 2 ? (m.relatedMatches?.[0]?.id ?? null) : null,
    venueName: m.stadium?.translations?.name?.EN ?? 'TBD',
    venueCity: m.stadium?.city?.translations?.name?.EN ?? 'TBD',
    team1,
    team2,
    live,
    final,
  };
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export function createUefaSource(competitionId: string, seasonYear: string): CompetitionSource {
  return {
    name: 'uefa',

    async fetchMatches() {
      const all: UefaMatch[] = [];
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const url = new URL(MATCHES_URL);
        url.searchParams.set('competitionId', competitionId);
        url.searchParams.set('seasonYear', seasonYear);
        // Qualifying rounds share the feed; only the tournament phase counts.
        url.searchParams.set('phase', 'TOURNAMENT');
        url.searchParams.set('offset', String(offset));
        url.searchParams.set('limit', String(PAGE_SIZE));
        url.searchParams.set('order', 'ASC');
        const page = parseOrThrow(z.array(matchSchema), await getJson(url), 'matches');
        all.push(...page);
        if (page.length < PAGE_SIZE) break;
        if (offset > 2000) throw new Error('uefa matches: too many pages');
      }
      return all.filter((m) => (m.competitionPhase ?? 'TOURNAMENT') === 'TOURNAMENT').map(mapMatch);
    },

    async fetchMatchesByIds(ids) {
      const out: SourceMatch[] = [];
      for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) {
        const url = new URL(MATCHES_URL);
        url.searchParams.set('matchId', ids.slice(i, i + IDS_PER_REQUEST).join(','));
        const page = parseOrThrow(z.array(matchSchema), await getJson(url), 'matches?matchId');
        out.push(...page.map(mapMatch));
      }
      return out;
    },

    async fetchStandings() {
      const url = new URL(STANDINGS_URL);
      url.searchParams.set('competitionId', competitionId);
      url.searchParams.set('seasonYear', seasonYear);
      const groups = parseOrThrow(standingsSchema, await getJson(url), 'standings').filter(
        (g) => (g.round?.phase ?? 'TOURNAMENT') === 'TOURNAMENT'
      );
      // A single table (the UCL league phase) has no group name of its own.
      const singleTable = groups.length === 1;
      const out: SourceStanding[] = [];
      for (const g of groups) {
        const groupName = singleTable ? null : (g.group?.metaData?.groupName ?? null);
        for (const item of g.items) {
          const team = mapTeam(item.team);
          if (!team) continue;
          out.push({
            team,
            groupName,
            rank: item.rank,
            played: item.played,
            win: item.won,
            draw: item.drawn,
            lose: item.lost,
            goalsFor: item.goalsFor,
            goalsAgainst: item.goalsAgainst,
            goalsDiff: item.goalDifference,
            points: item.points,
          });
        }
      }
      return out;
    },
  };
}
