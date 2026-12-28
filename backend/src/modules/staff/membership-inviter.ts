import { Injectable } from '@nestjs/common';
import type { Actor } from '../../common/access.js';
import { AppError } from '../../common/errors.js';
import type { Tx } from '../../database/db.service.js';
import type { ClinicRole } from '../../generated/prisma/enums.js';
import { AuditService } from '../audit/audit.service.js';
import { IdentityService, type IssuedLink } from '../identity/identity.service.js';

export interface NewMember {
  tenantId: string;
  email: string;
  displayName: string;
  phone?: string | null;
  roles: ClinicRole[];
  managesSchedules?: boolean;
  approvesAppointments?: boolean;
}

/** Shared by Clinic Admins (own clinic) and Super Admins (first admin of a clinic). */
@Injectable()
export class MembershipInviter {
  constructor(
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
  ) {}

  async invite(tx: Tx, actor: Actor, member: NewMember): Promise<{ membershipId: string; invitation: IssuedLink }> {
    const { tenantId, email, displayName, phone, roles, managesSchedules, approvesAppointments } = member;
    const user = await this.identity.findOrCreateUser(tx, email, displayName);
    const existing = await tx.membership.findFirst({ where: { tenantId, userId: user.id }, select: { id: true } });
    if (existing) throw AppError.conflict('ALREADY_STAFF', 'This person is already on the staff list of this clinic.');

    const membership = await tx.membership.create({
      data: { tenantId, userId: user.id, displayName, phone, roles, managesSchedules, approvesAppointments },
    });
    await this.audit.record(tx, actor, {
      action: 'staff.invited', entityType: 'membership', entityId: membership.id, tenantId,
      metadata: { name: displayName, roles },
    });
    const invitation = await this.identity.issueInvitation(tx, { userId: user.id, tenantId, membershipId: membership.id });
    return { membershipId: membership.id, invitation };
  }

  async renew(tx: Tx, actor: Actor, tenantId: string, membershipId: string): Promise<IssuedLink> {
    const membership = await tx.membership.findFirst({ where: { id: membershipId, tenantId } });
    if (!membership) throw AppError.notFound('Staff member');
    if (membership.status !== 'INVITED') {
      throw AppError.conflict('NOT_PENDING', 'Only pending invitations can be renewed.');
    }
    await this.audit.record(tx, actor, {
      action: 'staff.invitation_renewed', entityType: 'membership', entityId: membershipId, tenantId,
      metadata: { name: membership.displayName },
    });
    return this.identity.issueInvitation(tx, { userId: membership.userId, tenantId, membershipId });
  }
}
