import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type {
  DeleteAccountRequest,
  MeResponse,
  RiotAccountRequest,
  RiotPlatform,
  UpdateProfileRequest,
} from '@tacticians-arena/contracts';
import { normalizeRiotId } from '@tacticians-arena/contracts';
import type { PrismaClient, User } from '@tacticians-arena/db';
import { apiError, isUniqueViolation } from '../common/errors';
import { PRISMA } from '../prisma/prisma.module';
import { verifyPassword } from '../auth/tokens';

/** Self-serve organizer sign-up; paused while only admins host. */
export const ORGANIZER_SIGNUP_OPEN = false;

@Injectable()
export class MeService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async view(userId: string): Promise<MeResponse> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { riotAccount: true },
    });
    const riot = user.riotAccount;
    return {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerifiedAt !== null,
      username: user.username,
      roles: user.roles,
      country: user.country,
      bio: user.bio,
      hasPassword: user.passwordHash !== null,
      riotAccount: riot
        ? {
            gameName: riot.gameName,
            tagLine: riot.tagLine,
            platform: riot.platform as RiotPlatform,
            verified: riot.verifiedAt !== null,
            verificationMethod: riot.verificationMethod,
            pendingCheck:
              riot.checkIconId !== null && riot.checkExpiresAt && riot.checkExpiresAt > new Date()
                ? { iconId: riot.checkIconId, expiresAt: riot.checkExpiresAt.toISOString() }
                : null,
          }
        : null,
      createdAt: user.createdAt.toISOString(),
    };
  }

  async updateProfile(userId: string, input: UpdateProfileRequest): Promise<MeResponse> {
    try {
      await this.prisma.user.update({
        where: { id: userId },
        data: {
          ...(input.username !== undefined && {
            username: input.username,
            usernameNormalized: input.username.toLowerCase(),
          }),
          ...(input.country !== undefined && { country: input.country }),
          ...(input.bio !== undefined && { bio: input.bio || null }),
        },
      });
    } catch (error) {
      if (isUniqueViolation(error, 'username')) {
        throw apiError(HttpStatus.CONFLICT, 'username_taken', 'That username is taken.', {
          username: ['That username is taken.'],
        });
      }
      throw error;
    }
    return this.view(userId);
  }

  /**
   * Sets the Riot ID the player competes with. It starts unverified: anyone
   * can type any Riot ID, so it only counts as theirs once Riot confirms it
   * through the icon check, an admin, or later Riot Sign-On. Changing the
   * Riot ID drops the verification. Any edit cancels a pending icon check,
   * since it was started for the old Riot ID or server.
   */
  async setRiotAccount(userId: string, input: RiotAccountRequest): Promise<MeResponse> {
    const riotIdNormalized = normalizeRiotId(input.gameName, input.tagLine);
    const current = await this.prisma.riotAccount.findUnique({ where: { userId } });
    const sameId = current?.riotIdNormalized === riotIdNormalized;
    const data = {
      gameName: input.gameName,
      tagLine: input.tagLine,
      riotIdNormalized,
      platform: input.platform,
      checkIconId: null,
      checkPuuid: null,
      checkExpiresAt: null,
      ...(sameId ? {} : { verifiedAt: null, puuid: null, verificationMethod: null }),
    };
    await this.prisma.riotAccount.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
    return this.view(userId);
  }

  async removeRiotAccount(userId: string): Promise<MeResponse> {
    await this.prisma.riotAccount.deleteMany({ where: { userId } });
    return this.view(userId);
  }

  /**
   * Self-serve organizer sign-up is paused (10 Dec 2026): only admins run
   * tournaments for now. Set ORGANIZER_SIGNUP_OPEN to true to bring it back.
   */
  async becomeOrganizer(user: User): Promise<MeResponse> {
    if (!ORGANIZER_SIGNUP_OPEN) {
      throw apiError(
        HttpStatus.FORBIDDEN,
        'organizer_signup_paused',
        'Hosting tournaments is limited to admins for now.',
      );
    }
    if (!user.emailVerifiedAt) {
      throw apiError(
        HttpStatus.FORBIDDEN,
        'email_not_verified',
        'Verify your email before you start hosting tournaments.',
      );
    }
    if (!user.roles.includes('ORGANIZER')) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { roles: { push: 'ORGANIZER' } },
      });
    }
    return this.view(user.id);
  }

  async deleteAccount(user: User, input: DeleteAccountRequest): Promise<void> {
    if (user.passwordHash && !(await verifyPassword(user.passwordHash, input.password ?? ''))) {
      throw apiError(HttpStatus.BAD_REQUEST, 'wrong_password', 'Your password is not right.', {
        password: ['Your password is not right.'],
      });
    }
    await this.prisma.$transaction([
      // Sign-ups for events that have not started are simply dropped.
      this.prisma.tournamentRegistration.deleteMany({
        where: {
          userId: user.id,
          tournament: { status: { in: ['DRAFT', 'REGISTRATION', 'CHECK_IN'] } },
        },
      }),
      // Played events keep the entry so results and standings stay whole, without the person.
      this.prisma.tournamentRegistration.updateMany({
        where: { userId: user.id },
        data: { username: 'Deleted player', riotGameName: 'deleted', riotTagLine: '0000' },
      }),
      // Sessions, tokens, identities and the Riot account cascade.
      this.prisma.user.delete({ where: { id: user.id } }),
    ]);
  }
}
