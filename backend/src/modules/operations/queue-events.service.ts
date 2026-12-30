import { EventEmitter } from 'node:events';
import { Injectable } from '@nestjs/common';

export type QueueEventType =
  | 'queue.checked_in'
  | 'queue.called'
  | 'queue.recalled'
  | 'queue.consultation_started'
  | 'queue.completed'
  | 'queue.skipped'
  | 'queue.cancelled'
  | 'queue.no_show'
  | 'queue.returned_to_waiting'
  | 'queue.priority_changed'
  | 'queue.reordered'
  | 'queue.session_updated'
  | 'queue.config_updated'
  | 'queue.updated';

export interface QueueStreamEvent {
  tenantId: string;
  branchId: string;
  doctorProfileId: string;
  queueEntryId: string;
  event: QueueEventType;
  at: string;
}

/**
 * Tenant-scoped event hub for SSE queue updates.
 * Frontend falls back to controlled 5s polling behind multi-replica deployments.
 */
@Injectable()
export class QueueEventsService {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(200);
  }

  emit(event: Omit<QueueStreamEvent, 'at'>): void {
    const payload: QueueStreamEvent = { ...event, at: new Date().toISOString() };
    this.emitter.emit(`tenant:${event.tenantId}`, payload);
  }

  subscribe(tenantId: string, listener: (event: QueueStreamEvent) => void): () => void {
    const channel = `tenant:${tenantId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }
}
