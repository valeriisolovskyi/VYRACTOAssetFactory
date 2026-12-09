// Badges for the two independent statuses. Technical validation and artistic approval use
// different labels and shapes so they cannot be mistaken for each other.
import type { ArtReviewStatus, ValidationStatus } from '../catalog/types';
import { h } from './dom';

export const VALIDATION_LABEL: Record<ValidationStatus, string> = {
  passed: 'Validation passed',
  failed: 'Validation failed',
  pending: 'Validation pending',
  not_recorded: 'Validation not recorded',
};

export const ART_LABEL: Record<ArtReviewStatus, string> = {
  approved: 'Art approved',
  pending: 'Art review pending',
  rejected: 'Art rejected',
  not_recorded: 'Art review not recorded',
};

const SHORT_VALIDATION: Record<ValidationStatus, string> = { passed: 'Passed', failed: 'Failed', pending: 'Pending', not_recorded: 'Not recorded' };
const SHORT_ART: Record<ArtReviewStatus, string> = { approved: 'Approved', pending: 'Pending', rejected: 'Rejected', not_recorded: 'Not recorded' };

export function validationBadge(s: ValidationStatus): HTMLElement {
  return h('span', { class: `badge badge-tech is-${s}`, title: VALIDATION_LABEL[s] }, h('span', { class: 'badge-kind' }, 'Tech'), SHORT_VALIDATION[s]);
}

export function artBadge(s: ArtReviewStatus): HTMLElement {
  return h('span', { class: `badge badge-art is-${s}`, title: ART_LABEL[s] }, h('span', { class: 'badge-kind' }, 'Art'), SHORT_ART[s]);
}
