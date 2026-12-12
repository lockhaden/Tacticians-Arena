import { randomInt } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  RIOT_ICON_CHECK_MINUTES,
  VERIFICATION_ICON_IDS,
  normalizeRiotId,
  type RiotPlatform,
} from '@tacticians-arena/contracts';
import type { PrismaClient, RiotVerificationMethod, User } from '@tacticians-arena/db';
import { apiError } from '../common/errors';
import { PRISMA } from '../prisma/prisma.module';
import { RIOT_CLIENT, type RiotClient, RiotUnavailableError } from './riot-client';

/** Picks an index below n. Injected so tests can be deterministic. */
export type PickIndex = (n: number) => number;
export const PICK_INDEX = Symbol('PICK_INDEX');
export const cryptoPickIndex: PickIndex = (n) => randomInt(n);

const riotDown = () =>
  apiError(
    HttpStatus.SERVICE_UNAVAILABLE,
    'riot_unavailable',
    'The automatic Riot ID check is not available right now. Try again later, or an admin can confirm your Riot ID.',
  );

/**
 * Confirms that a player owns the Riot ID they entered, by asking them to
 * switch their profile icon to one we pick and then reading it back from
 * Riot. Beta method until Riot Sign-On is approved.
 */
@Injectable()
export class RiotVerificationService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(RIOT_CLIENT) private readonly riot: RiotClient,
    @Inject(PICK_INDEX) private readonly pick: PickIndex,
  ) {}

  async startIconCheck(userId: string): Promise<void> {
    const account = await this.prisma.riotAccount.findUnique({ where: { userId } });
    if (!account) {
      throw apiError(HttpStatus.BAD_REQUEST, 'no_riot_id', 'Add your Riot ID first.');
    }
    if (account.verifiedAt) {
      throw apiError(HttpStatus.CONFLICT, 'already_verified', 'Your Riot ID is already confirmed.');
    }
    const platform = account.platform as RiotPlatform;
    const { riotAccount, summoner } = await this.callRiot(async () => {
      const riotAccount = await this.riot.accountByRiotId(
        account.gameName,
        account.tagLine,
        platform,
      );
      const summoner =
        riotAccount && (await this.riot.tftSummonerByPuuid(riotAccount.puuid, platform));
      return { riotAccount, summoner };
    });
    if (!riotAccount) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        'riot_id_not_found',
        `Riot has no account called ${account.gameName}#${account.tagLine}. Check the spelling and tag.`,
      );
    }
    if (!summoner) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        'no_profile_on_server',
        `That Riot account has no TFT profile on ${platform}. Check the server.`,
      );
    }
    // Never ask for the icon they already have: that would pass without proof.
    const choices = VERIFICATION_ICON_IDS.filter((id) => id !== summoner.profileIconId);
    const iconId = choices[this.pick(choices.length)]!;
    await this.prisma.riotAccount.update({
      where: { id: account.id },
      data: {
        // Riot's spelling and capitalisation of the Riot ID.
        gameName: riotAccount.gameName,
        tagLine: riotAccount.tagLine,
        checkIconId: iconId,
        checkPuuid: riotAccount.puuid,
        checkExpiresAt: new Date(Date.now() + RIOT_ICON_CHECK_MINUTES * 60_000),
      },
    });
  }

  async finishIconCheck(userId: string): Promise<void> {
    const account = await this.prisma.riotAccount.findUnique({ where: { userId } });
    if (!account?.checkPuuid || account.checkIconId === null || !account.checkExpiresAt) {
      throw apiError(HttpStatus.BAD_REQUEST, 'no_check_pending', 'Start a Riot ID check first.');
    }
    if (account.checkExpiresAt <= new Date()) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        'check_expired',
        'The check ran out of time. Start a new one.',
      );
    }
    const puuid = account.checkPuuid;
    const summoner = await this.callRiot(() =>
      this.riot.tftSummonerByPuuid(puuid, account.platform as RiotPlatform),
    );
    if (!summoner || summoner.profileIconId !== account.checkIconId) {
      throw apiError(
        HttpStatus.CONFLICT,
        'icon_not_changed',
        'Riot does not show the new icon yet. Make sure you picked the right one; it can take a minute to update.',
      );
    }
    await this.confirm(account.id, 'ICON', puuid);
  }

  /** Manual fallback: an admin has checked the Riot ID by other means. */
  async adminConfirm(admin: User, userId: string): Promise<void> {
    const account = await this.prisma.riotAccount.findUnique({
      where: { userId },
      include: { user: { select: { username: true } } },
    });
    if (!account) {
      throw apiError(HttpStatus.NOT_FOUND, 'no_riot_id', 'That user has no Riot ID.');
    }
    await this.confirm(account.id, 'ADMIN', account.puuid, {
      actorId: admin.id,
      action: 'riot_id.confirmed_by_admin',
      data: {
        userId,
        username: account.user.username,
        riotId: `${account.gameName}#${account.tagLine}`,
        platform: account.platform,
      },
    });
  }

  /**
   * Marks the Riot ID as the player's. The newest proof wins: any other
   * player's confirmed claim on the same Riot ID or Riot account loses its
   * confirmation, since accounts change hands and names get reused.
   */
  private async confirm(
    accountId: string,
    method: RiotVerificationMethod,
    puuid: string | null,
    audit?: { actorId: string; action: string; data: Record<string, string> },
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      if (audit) await tx.auditLogEntry.create({ data: audit });
      const account = await tx.riotAccount.findUniqueOrThrow({ where: { id: accountId } });
      await tx.riotAccount.updateMany({
        where: {
          id: { not: accountId },
          OR: [
            { riotIdNormalized: account.riotIdNormalized, verifiedAt: { not: null } },
            ...(puuid ? [{ puuid }] : []),
          ],
        },
        data: { verifiedAt: null, verificationMethod: null, puuid: null },
      });
      await tx.riotAccount.update({
        where: { id: accountId },
        data: {
          verifiedAt: new Date(),
          verificationMethod: method,
          puuid,
          // Keep the lookup key in line with Riot's spelling.
          riotIdNormalized: normalizeRiotId(account.gameName, account.tagLine),
          checkIconId: null,
          checkPuuid: null,
          checkExpiresAt: null,
        },
      });
    });
  }

  private async callRiot<T>(call: () => Promise<T>): Promise<T> {
    if (!this.riot.enabled) throw riotDown();
    try {
      return await call();
    } catch (error) {
      if (error instanceof RiotUnavailableError) throw riotDown();
      throw error;
    }
  }
}
