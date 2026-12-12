import { randomInt } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  type AuditLogResponse,
  type ManageResponse,
  type ManagedTournament,
  type NextAction,
  type CreateTournamentRequest,
  type LobbyResultRequest,
  type LobbyView,
  type RiotPlatform,
  type TournamentConfig,
  type TournamentDetail,
  type TournamentListResponse,
  type TournamentStatus,
  type TournamentSummary,
  type UpdateTournamentRequest,
  tournamentConfigSchema,
  normalizeRiotId,
} from '@tacticians-arena/contracts';
import { Prisma, type PrismaClient, type User } from '@tacticians-arena/db';
import {
  EngineError,
  checkLobbyResult,
  effectivePlacements,
  type Entrant,
  type Lobby,
  type Placement,
} from '@tacticians-arena/engine';
import { apiError, isUniqueViolation } from '../common/errors';
import { PRISMA } from '../prisma/prisma.module';
import { type StoredGame, TournamentEngine, isComplete } from './engine-adapter';

type Db = PrismaClient | Prisma.TransactionClient;

const ACTIVE: TournamentStatus[] = ['LIVE', 'CHECK_IN', 'REGISTRATION'];
const BEFORE_START: TournamentStatus[] = ['DRAFT', 'REGISTRATION', 'CHECK_IN'];

const json = (value: unknown) => value as Prisma.InputJsonValue;

/**
 * Who may run a tournament. Self-serve organizers are paused, so for now only
 * admins manage events; once organizers return, the creator will qualify too.
 */
export function canManage(user: User | null): boolean {
  return user?.roles.includes('ADMIN') ?? false;
}

const notFound = () => apiError(HttpStatus.NOT_FOUND, 'not_found', 'Tournament not found.');

const withEverything = {
  registrations: {
    orderBy: [{ seed: 'asc' }, { createdAt: 'asc' }],
    // To show a Riot ID as confirmed once the player confirms it after registering.
    include: {
      user: { select: { riotAccount: { select: { riotIdNormalized: true, verifiedAt: true } } } },
    },
  },
  games: { orderBy: { sequence: 'asc' }, include: { results: true } },
} satisfies Prisma.TournamentInclude;

type FullTournament = Prisma.TournamentGetPayload<{ include: typeof withEverything }>;

function storedGames(t: FullTournament): StoredGame[] {
  return t.games.map((g) => ({
    sequence: g.sequence,
    stage: g.stage,
    gameInStage: g.gameInStage,
    lobbies: g.lobbies as unknown as Lobby[],
    results: g.results.map((r) => ({
      lobbyIndex: r.lobbyIndex,
      placements: r.placements as unknown as Placement[],
    })),
  }));
}

/**
 * The Riot ID snapshot counts as confirmed if it was at registration, or if the
 * player has since confirmed that same Riot ID on their profile.
 */
function riotConfirmed(r: FullTournament['registrations'][number]): boolean {
  const account = r.user?.riotAccount;
  return (
    r.riotVerified ||
    (account?.verifiedAt != null &&
      account.riotIdNormalized === normalizeRiotId(r.riotGameName, r.riotTagLine))
  );
}

/** Where a lobby result comes from. */
export type ResultOrigin =
  | { source: 'MANUAL' }
  | {
      source: 'RIOT_API';
      matchId: string;
      /** Leave an existing result alone. */ onlyIfEmpty: boolean;
    };

/** The best-seeded player of a lobby hosts it. */
export function lobbyLeader(entrants: string[], seeds: Map<string, number>): string {
  return entrants.reduce((best, e) =>
    (seeds.get(e) ?? Infinity) < (seeds.get(best) ?? Infinity) ? e : best,
  );
}

function configOf(t: { config: unknown }): TournamentConfig {
  return tournamentConfigSchema.parse(t.config);
}

function entrantsOf(registrations: Array<{ id: string; seed: number }>): Entrant[] {
  return registrations.map((r) => ({ id: r.id, seed: r.seed }));
}

@Injectable()
export class TournamentsService {
  /** Events started by this process; lets the Riot import sweep skip the database while nothing is live. */
  startedCount = 0;

  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  async list(viewer: User | null): Promise<TournamentListResponse> {
    const rows = await this.prisma.tournament.findMany({
      where: canManage(viewer) ? {} : { status: { not: 'DRAFT' } },
      include: { registrations: { select: { checkedInAt: true } } },
      // The 200 latest by date; older events drop off the end, not new ones.
      orderBy: { startsAt: 'desc' },
      take: 200,
    });
    const rank = (s: TournamentStatus) =>
      s === 'DRAFT' ? 0 : ACTIVE.includes(s) ? 1 : 2; /* finished last */
    const sorted = [...rows].sort((a, b) => {
      const d = rank(a.status) - rank(b.status);
      if (d !== 0) return d;
      // Upcoming soonest first; finished most recent first.
      const t = a.startsAt.getTime() - b.startsAt.getTime();
      return rank(a.status) === 2 ? -t : t;
    });
    return {
      tournaments: sorted.map((t) =>
        this.summary(
          t,
          t.registrations.length,
          t.registrations.filter((r) => r.checkedInAt).length,
        ),
      ),
    };
  }

  async detail(id: string, viewer: User | null): Promise<Omit<TournamentDetail, 'riotImport'>> {
    const t = await this.load(this.prisma, id, viewer);
    const manage = canManage(viewer);
    const games = storedGames(t);
    const config = configOf(t);
    const names = new Map(t.registrations.map((r) => [r.id, r.username]));

    let standings: TournamentDetail['standings'] = [];
    let startProblem: string | null = null;
    const playing = t.registrations.filter((r) => r.playing);
    if (playing.length > 0) {
      try {
        standings = new TournamentEngine(config, t.seed, entrantsOf(playing), games)
          .standings()
          .map((s) => ({
            entrantId: s.entrantId,
            rank: s.rank,
            ...(s.rankTo === undefined ? {} : { rankTo: s.rankTo }),
            ...(s.points === undefined ? {} : { points: s.points }),
            ...(s.eliminatedAfter === undefined ? {} : { eliminatedAfter: s.eliminatedAfter }),
            games: s.stats.games,
            firstPlaces: s.stats.firstPlaces,
            topFours: s.stats.topFours,
            placements: s.stats.placements,
          }));
      } catch (error) {
        if (!(error instanceof EngineError)) throw error;
        startProblem = this.readable(error.message, names);
      }
    } else if (manage && BEFORE_START.includes(t.status)) {
      startProblem = this.startProblem(t, config);
    }

    const latest = t.games.at(-1)?.sequence;
    const mine = viewer ? t.registrations.find((r) => r.userId === viewer.id) : undefined;
    return {
      ...this.summary(
        t,
        t.registrations.length,
        t.registrations.filter((r) => r.checkedInAt).length,
      ),
      description: t.description,
      requireConfirmedRiotId: t.requireConfirmedRiotId,
      config,
      publishedAt: t.publishedAt?.toISOString() ?? null,
      startedAt: t.startedAt?.toISOString() ?? null,
      completedAt: t.completedAt?.toISOString() ?? null,
      entrants: t.registrations.map((r) => ({
        id: r.id,
        username: r.username,
        riotId: `${r.riotGameName}#${r.riotTagLine}`,
        riotVerified: riotConfirmed(r),
        seed: r.seed,
        checkedIn: r.checkedInAt !== null,
        playing: r.playing,
      })),
      games: t.games.map((g, i) => {
        const seeds = new Map(t.registrations.map((r) => [r.id, r.seed]));
        const stored = games[i] as StoredGame;
        return {
          sequence: g.sequence,
          stage: g.stage,
          gameInStage: g.gameInStage,
          isFinal: g.isFinal,
          complete: isComplete(stored),
          editable: g.sequence === latest && t.status !== 'CANCELLED',
          lobbies: stored.lobbies.map((lobby): LobbyView => {
            const row = g.results.find((r) => r.lobbyIndex === lobby.index);
            const placements = (row?.placements ?? []) as unknown as Placement[];
            return {
              index: lobby.index,
              entrants: lobby.entrants,
              leaderId: lobbyLeader(lobby.entrants, seeds),
              result: row
                ? {
                    placements,
                    counted: Object.fromEntries(
                      effectivePlacements({ lobbyIndex: lobby.index, placements }).map((p) => [
                        p.entrantId,
                        p.placement,
                      ]),
                    ),
                    enteredAt: row.updatedAt.toISOString(),
                    source: row.source,
                    riotMatchId: row.riotMatchId,
                  }
                : null,
            };
          }),
        };
      }),
      standings,
      startProblem,
      viewer: {
        signedIn: viewer !== null,
        canManage: manage,
        registration: mine ? { id: mine.id, checkedIn: mine.checkedInAt !== null } : null,
        registerBlocker: mine ? null : await this.registerBlocker(t, viewer),
      },
    };
  }

  /** Every event the viewer runs, with its progress and the next thing to do. */
  async manage(viewer: User): Promise<ManageResponse> {
    const rows = await this.prisma.tournament.findMany({
      where: canManage(viewer) ? {} : { id: { in: [] } },
      include: withEverything,
      // The 200 latest by date; older events drop off the end, not new ones.
      orderBy: { startsAt: 'desc' },
      take: 200,
    });
    const tournaments = rows.map((t): ManagedTournament => {
      const game = t.games.at(-1);
      const lobbiesTotal = game ? (game.lobbies as unknown as Lobby[]).length : 0;
      const current =
        t.status === 'LIVE' && game
          ? {
              sequence: game.sequence,
              stage: game.stage,
              gameInStage: game.gameInStage,
              isFinal: game.isFinal,
              lobbiesReported: game.results.length,
              lobbiesTotal,
            }
          : null;
      const nextAction: NextAction =
        t.status === 'DRAFT'
          ? 'publish'
          : t.status === 'REGISTRATION'
            ? 'open_check_in'
            : t.status === 'CHECK_IN'
              ? 'start'
              : current && current.lobbiesReported < current.lobbiesTotal
                ? 'results'
                : 'none';
      return {
        ...this.summary(
          t,
          t.registrations.length,
          t.registrations.filter((r) => r.checkedInAt).length,
        ),
        currentGame: current,
        gamesPlayed: storedGames(t).filter(isComplete).length,
        nextAction,
        startProblem: BEFORE_START.includes(t.status) ? this.startProblem(t, configOf(t)) : null,
      };
    });
    return { tournaments };
  }

  async auditLog(id: string, viewer: User): Promise<AuditLogResponse> {
    await this.load(this.prisma, id, viewer);
    const entries = await this.prisma.auditLogEntry.findMany({
      where: { tournamentId: id },
      include: { actor: { select: { username: true } } },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    return {
      entries: entries.map((e) => ({
        id: e.id,
        action: e.action,
        actor: e.actor?.username ?? null,
        data: e.data,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }

  // -------------------------------------------------------------------------
  // Managing (admins)
  // -------------------------------------------------------------------------

  async create(admin: User, input: CreateTournamentRequest): Promise<{ id: string }> {
    const t = await this.prisma.$transaction(async (tx) => {
      const created = await tx.tournament.create({
        data: {
          name: input.name,
          description: input.description || null,
          format: input.config.format,
          config: json(input.config),
          platform: input.platform,
          startsAt: new Date(input.startsAt),
          ...(input.timeZone !== undefined && { timeZone: input.timeZone }),
          maxPlayers: input.maxPlayers,
          requireConfirmedRiotId: input.requireConfirmedRiotId ?? true,
          seed: randomInt(0, 2 ** 31 - 1),
          createdById: admin.id,
        },
      });
      await this.audit(tx, admin, created.id, 'tournament.created', input);
      return created;
    });
    return { id: t.id };
  }

  async update(admin: User, id: string, input: UpdateTournamentRequest): Promise<void> {
    const t = await this.load(this.prisma, id, admin);
    if (!BEFORE_START.includes(t.status)) {
      throw apiError(
        HttpStatus.CONFLICT,
        'already_started',
        'A tournament that has started cannot be edited.',
      );
    }
    if (input.maxPlayers !== undefined && input.maxPlayers < t.registrations.length) {
      throw apiError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Some fields need fixing.', {
        maxPlayers: [`${t.registrations.length} players are already registered.`],
      });
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.tournament.update({
        where: { id },
        data: {
          ...(input.name !== undefined && { name: input.name }),
          ...(input.description !== undefined && { description: input.description || null }),
          ...(input.platform !== undefined && { platform: input.platform }),
          ...(input.startsAt !== undefined && { startsAt: new Date(input.startsAt) }),
          ...(input.timeZone !== undefined && { timeZone: input.timeZone }),
          ...(input.maxPlayers !== undefined && { maxPlayers: input.maxPlayers }),
          ...(input.requireConfirmedRiotId !== undefined && {
            requireConfirmedRiotId: input.requireConfirmedRiotId,
          }),
          ...(input.config !== undefined && {
            format: input.config.format,
            config: json(input.config),
          }),
        },
      });
      await this.audit(tx, admin, id, 'tournament.updated', input);
    });
  }

  /** Opens registration. */
  async publish(admin: User, id: string): Promise<void> {
    await this.move(admin, id, ['DRAFT'], 'REGISTRATION', 'tournament.published', {
      publishedAt: new Date(),
    });
  }

  async openCheckIn(admin: User, id: string): Promise<void> {
    await this.move(admin, id, ['REGISTRATION'], 'CHECK_IN', 'tournament.check_in_opened');
  }

  async cancel(admin: User, id: string): Promise<void> {
    await this.move(
      admin,
      id,
      ['DRAFT', 'REGISTRATION', 'CHECK_IN', 'LIVE'],
      'CANCELLED',
      'tournament.cancelled',
    );
  }

  /**
   * Starts the event. During check-in only checked-in players play; when
   * check-in was skipped, every registered player does. Seeds are renumbered
   * 1..n in their current order and the first lobbies are formed.
   */
  async start(admin: User, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const t = await this.load(tx, id, admin, true);
      if (t.status !== 'REGISTRATION' && t.status !== 'CHECK_IN') {
        throw this.wrongStatus(t.status);
      }
      const players = this.candidates(t);
      if (players.length < 2) {
        throw apiError(
          HttpStatus.CONFLICT,
          'not_enough_players',
          t.status === 'CHECK_IN'
            ? 'At least 2 players must be checked in to start.'
            : 'At least 2 players must be registered to start.',
        );
      }
      const entrants = players.map((r, i) => ({ id: r.id, seed: i + 1 }));
      const step = this.engineStep(t, entrants, []);
      // One statement for all players, not one round trip each.
      await tx.$executeRaw`
        UPDATE tournament_registrations AS r SET playing = true, seed = v.seed
        FROM unnest(${entrants.map((e) => e.id)}::uuid[], ${entrants.map((e) => e.seed)}::int[]) AS v(id, seed)
        WHERE r.id = v.id`;
      await tx.tournament.update({
        where: { id },
        data: { status: 'LIVE', startedAt: new Date() },
      });
      if (step.kind === 'game') {
        await tx.tournamentGame.create({
          data: {
            tournamentId: id,
            sequence: 0,
            stage: step.stage,
            gameInStage: step.gameInStage,
            isFinal: step.isFinal,
            lobbies: json(step.lobbies),
          },
        });
      }
      await this.audit(tx, admin, id, 'tournament.started', { players: entrants.length });
    });
    this.startedCount += 1;
  }

  async removeRegistration(admin: User, id: string, registrationId: string): Promise<void> {
    const t = await this.load(this.prisma, id, admin);
    if (!BEFORE_START.includes(t.status)) {
      throw apiError(
        HttpStatus.CONFLICT,
        'already_started',
        'Players cannot be removed once the tournament has started. Mark them as no-shows instead.',
      );
    }
    const reg = t.registrations.find((r) => r.id === registrationId);
    if (!reg) throw apiError(HttpStatus.NOT_FOUND, 'not_found', 'Registration not found.');
    await this.prisma.$transaction(async (tx) => {
      await tx.tournamentRegistration.delete({ where: { id: reg.id } });
      await this.audit(tx, admin, id, 'registration.removed', { username: reg.username });
    });
  }

  async setCheckIn(
    admin: User,
    id: string,
    registrationId: string,
    checkedIn: boolean,
  ): Promise<void> {
    const t = await this.load(this.prisma, id, admin);
    if (t.status !== 'CHECK_IN') throw this.wrongStatus(t.status);
    const reg = t.registrations.find((r) => r.id === registrationId);
    if (!reg) throw apiError(HttpStatus.NOT_FOUND, 'not_found', 'Registration not found.');
    await this.prisma.$transaction(async (tx) => {
      await tx.tournamentRegistration.update({
        where: { id: reg.id },
        data: { checkedInAt: checkedIn ? (reg.checkedInAt ?? new Date()) : null },
      });
      await this.audit(
        tx,
        admin,
        id,
        checkedIn ? 'registration.checked_in' : 'registration.check_in_undone',
        {
          username: reg.username,
        },
      );
    });
  }

  /**
   * Enters or corrects one lobby's placements. Only the latest game can be
   * changed: later lobbies were formed from earlier results. When the last
   * lobby of a game is in, the next game is formed or the event completes.
   */
  async submitResult(
    admin: User | null,
    id: string,
    sequence: number,
    lobbyIndex: number,
    input: LobbyResultRequest,
    origin: ResultOrigin = { source: 'MANUAL' },
  ): Promise<'saved' | 'unchanged' | 'kept'> {
    return this.prisma.$transaction(async (tx) => {
      // Imports run without a signed-in admin; drafts are never live, so any viewer that can manage works.
      const t = await this.load(tx, id, admin, true);
      if (t.status !== 'LIVE' && t.status !== 'COMPLETED') throw this.wrongStatus(t.status);
      const game = t.games.find((g) => g.sequence === sequence);
      if (!game) throw apiError(HttpStatus.NOT_FOUND, 'not_found', 'Game not found.');
      if (game.sequence !== t.games.at(-1)?.sequence) {
        throw apiError(
          HttpStatus.CONFLICT,
          'game_locked',
          'Only the latest game can be changed: later lobbies were formed from these results.',
        );
      }
      const lobby = (game.lobbies as unknown as Lobby[]).find((l) => l.index === lobbyIndex);
      if (!lobby) throw apiError(HttpStatus.NOT_FOUND, 'not_found', 'Lobby not found.');

      const placements: Placement[] = input.placements.map((p) =>
        p.noShow
          ? { entrantId: p.entrantId, noShow: true }
          : { entrantId: p.entrantId, placement: p.placement as number },
      );
      const names = new Map(t.registrations.map((r) => [r.id, r.username]));
      const problems = checkLobbyResult(lobby, { lobbyIndex, placements });
      if (problems.length > 0) {
        throw apiError(
          HttpStatus.BAD_REQUEST,
          'invalid_result',
          problems.map((p) => this.readable(p, names)).join(' '),
        );
      }

      const before = game.results.find((r) => r.lobbyIndex === lobbyIndex);
      // An automatic import never replaces a result that is already in.
      if (before && origin.source === 'RIOT_API' && origin.onlyIfEmpty) return 'kept';
      // Saving the same placements again changes nothing and is not logged.
      const key = (list: Placement[]) =>
        JSON.stringify([...list].sort((a, b) => (a.entrantId < b.entrantId ? -1 : 1)));
      if (before && key(before.placements as unknown as Placement[]) === key(placements)) {
        return 'unchanged';
      }
      const row = {
        placements: json(placements),
        enteredById: admin?.id ?? null,
        source: origin.source,
        riotMatchId: origin.source === 'RIOT_API' ? origin.matchId : null,
      };
      const saved = await tx.lobbyGameResult.upsert({
        where: { gameId_lobbyIndex: { gameId: game.id, lobbyIndex } },
        create: { gameId: game.id, lobbyIndex, ...row },
        update: { ...row, verifiedAt: new Date() },
      });
      const named = (list: Placement[]) =>
        list.map((p) => ({ ...p, username: names.get(p.entrantId) ?? null }));
      const action =
        origin.source === 'RIOT_API'
          ? 'result.imported'
          : before
            ? 'result.corrected'
            : 'result.entered';
      await this.audit(tx, admin, id, action, {
        game: sequence + 1,
        lobby: lobbyIndex + 1,
        ...(origin.source === 'RIOT_API' && { riotMatchId: origin.matchId }),
        ...(before && { before: named(before.placements as unknown as Placement[]) }),
        after: named(placements),
      });

      // Replay with the new result and move the event on if the game is complete.
      // The tournament row is locked, so the copy loaded above plus this result is current.
      game.results = [...game.results.filter((r) => r.lobbyIndex !== lobbyIndex), saved];
      const fresh = t;
      const latest = storedGames(fresh).at(-1) as StoredGame;
      if (!isComplete(latest)) return 'saved';
      const playing = fresh.registrations.filter((r) => r.playing);
      const step = this.engineStep(fresh, entrantsOf(playing), storedGames(fresh));
      if (step.kind === 'complete') {
        if (fresh.status !== 'COMPLETED') {
          await tx.tournament.update({
            where: { id },
            data: { status: 'COMPLETED', completedAt: new Date() },
          });
          await this.audit(tx, admin, id, 'tournament.completed', {});
        }
        return 'saved';
      }
      await tx.tournamentGame.create({
        data: {
          tournamentId: id,
          sequence: sequence + 1,
          stage: step.stage,
          gameInStage: step.gameInStage,
          isFinal: step.isFinal,
          lobbies: json(step.lobbies),
        },
      });
      return 'saved';
    });
  }

  // -------------------------------------------------------------------------
  // Players
  // -------------------------------------------------------------------------

  async register(user: User, id: string): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        // Locked so two last-minute sign-ups cannot both take the final spot.
        const t = await this.load(tx, id, user, true);
        if (t.registrations.some((r) => r.userId === user.id)) return;
        const blocker = await this.registerBlocker(t, user);
        if (blocker) throw apiError(HttpStatus.CONFLICT, 'cannot_register', blocker);
        const riot = await tx.riotAccount.findUniqueOrThrow({ where: { userId: user.id } });
        await tx.tournamentRegistration.create({
          data: {
            tournamentId: id,
            userId: user.id,
            username: user.username,
            riotGameName: riot.gameName,
            riotTagLine: riot.tagLine,
            riotVerified: riot.verifiedAt !== null,
            riotPuuid: riot.verifiedAt !== null ? riot.puuid : null,
            seed: Math.max(0, ...t.registrations.map((r) => r.seed)) + 1,
          },
        });
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }

  async withdraw(user: User, id: string): Promise<void> {
    const t = await this.load(this.prisma, id, user);
    if (t.status !== 'REGISTRATION' && t.status !== 'CHECK_IN') {
      throw apiError(
        HttpStatus.CONFLICT,
        'already_started',
        'You can only withdraw before the tournament starts.',
      );
    }
    await this.prisma.tournamentRegistration.deleteMany({
      where: { tournamentId: id, userId: user.id },
    });
  }

  async checkIn(user: User, id: string): Promise<void> {
    const t = await this.load(this.prisma, id, user);
    if (t.status !== 'CHECK_IN') {
      throw apiError(HttpStatus.CONFLICT, 'check_in_closed', 'Check-in is not open.');
    }
    const reg = t.registrations.find((r) => r.userId === user.id);
    if (!reg) {
      throw apiError(HttpStatus.CONFLICT, 'not_registered', 'Register before you check in.');
    }
    if (!reg.checkedInAt) {
      await this.prisma.tournamentRegistration.update({
        where: { id: reg.id },
        data: { checkedInAt: new Date() },
      });
    }
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  /** Loads a tournament the viewer may see. Drafts are hidden from everyone but managers. */
  private async load(db: Db, id: string, viewer: User | null, lock = false) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
    if (lock) {
      // Serializes changes to one tournament (start, results) across requests.
      await db.$executeRaw`SELECT 1 FROM tournaments WHERE id = ${id}::uuid FOR UPDATE`;
    }
    const t = await db.tournament.findUnique({ where: { id }, include: withEverything });
    if (!t || (t.status === 'DRAFT' && !canManage(viewer))) throw notFound();
    return t;
  }

  private async move(
    admin: User,
    id: string,
    from: TournamentStatus[],
    to: TournamentStatus,
    action: string,
    extra: Prisma.TournamentUpdateInput = {},
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const t = await this.load(tx, id, admin, true);
      if (!from.includes(t.status)) throw this.wrongStatus(t.status);
      await tx.tournament.update({ where: { id }, data: { status: to, ...extra } });
      await this.audit(tx, admin, id, action, { from: t.status, to });
    });
  }

  private wrongStatus(status: TournamentStatus) {
    const words: Record<TournamentStatus, string> = {
      DRAFT: 'is still a draft',
      REGISTRATION: 'is open for registration',
      CHECK_IN: 'is in check-in',
      LIVE: 'is live',
      COMPLETED: 'has finished',
      CANCELLED: 'was cancelled',
    };
    return apiError(
      HttpStatus.CONFLICT,
      'wrong_status',
      `That can't be done now: the tournament ${words[status]}.`,
    );
  }

  /** Players who would play if the event started now. */
  private candidates(t: FullTournament) {
    return t.status === 'CHECK_IN'
      ? t.registrations.filter((r) => r.checkedInAt !== null)
      : t.registrations;
  }

  /** Dry run of the start: what would stop it with the current players. */
  private startProblem(t: FullTournament, config: TournamentConfig): string | null {
    const players = t.status === 'DRAFT' ? t.registrations : this.candidates(t);
    if (players.length < 2) return null;
    try {
      new TournamentEngine(
        config,
        t.seed,
        players.map((r, i) => ({ id: r.id, seed: i + 1 })),
        [],
      ).next();
      return null;
    } catch (error) {
      if (error instanceof EngineError) return error.message;
      throw error;
    }
  }

  private engineStep(t: FullTournament, entrants: Entrant[], games: StoredGame[]) {
    const names = new Map(t.registrations.map((r) => [r.id, r.username]));
    try {
      return new TournamentEngine(configOf(t), t.seed, entrants, games).next();
    } catch (error) {
      if (error instanceof EngineError) {
        throw apiError(HttpStatus.CONFLICT, 'format_problem', this.readable(error.message, names));
      }
      throw error;
    }
  }

  /** Engine messages name entrants by registration id; show usernames instead. */
  private readable(message: string, names: Map<string, string>): string {
    let out = message;
    for (const [id, name] of names) out = out.split(id).join(name);
    return out;
  }

  private async registerBlocker(t: FullTournament, user: User | null): Promise<string | null> {
    if (t.status === 'DRAFT') return 'Registration has not opened yet.';
    if (t.status !== 'REGISTRATION' && t.status !== 'CHECK_IN') return 'Registration is closed.';
    if (!user) return 'Sign in to register.';
    if (!user.emailVerifiedAt) return 'Confirm your email to register.';
    const riot = await this.prisma.riotAccount.findUnique({ where: { userId: user.id } });
    if (!riot) return 'Add your Riot ID on your profile to register.';
    if (riot.platform !== t.platform) {
      return `This tournament is played on ${t.platform}; your Riot ID is on ${riot.platform}.`;
    }
    if (t.requireConfirmedRiotId && !riot.verifiedAt) {
      return 'Confirm your Riot ID on your profile to register.';
    }
    if (t.registrations.length >= t.maxPlayers) return 'The tournament is full.';
    return null;
  }

  private summary(
    t: {
      id: string;
      name: string;
      game: string;
      format: TournamentSummary['format'];
      status: TournamentStatus;
      platform: string;
      startsAt: Date;
      timeZone: string;
      maxPlayers: number;
    },
    registeredCount: number,
    checkedInCount: number,
  ): TournamentSummary {
    return {
      id: t.id,
      name: t.name,
      game: t.game,
      format: t.format,
      status: t.status,
      platform: t.platform as RiotPlatform,
      startsAt: t.startsAt.toISOString(),
      timeZone: t.timeZone,
      maxPlayers: t.maxPlayers,
      registeredCount,
      checkedInCount,
    };
  }

  private async audit(
    db: Db,
    actor: User | null,
    tournamentId: string,
    action: string,
    data: unknown,
  ): Promise<void> {
    await db.auditLogEntry.create({
      data: { actorId: actor?.id ?? null, tournamentId, action, data: json(data ?? {}) },
    });
  }
}
