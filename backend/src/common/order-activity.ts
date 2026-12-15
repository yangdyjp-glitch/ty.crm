import type { Prisma } from '@prisma/client';

// Keep the audit entry atomic with its mutation. Only field names are needed
// by the activity feed, not contract text, payment details or other values.
export async function auditOrderMutation<T extends object>(
  tx: Prisma.TransactionClient, operatorId: number, orderId: number, action: string,
  before: T, after: T, fields: (keyof T)[],
) {
  const changes = fields.filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
  if (!changes.length) return;
  await tx.auditLog.create({ data: {
    operatorId, relatedType: 'Order', relatedId: orderId, action, fieldName: changes.join(','),
  } });
}
