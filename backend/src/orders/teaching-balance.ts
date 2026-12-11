import type { Prisma } from '@prisma/client';

export function isFeedbackObject(value: Prisma.JsonValue | undefined): value is Prisma.JsonObject {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function wholeNumber(value: Prisma.JsonValue | undefined, minimum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

// S-Profile keeps legacy minutes and decimal course units exactly at this scale.
const minuteScale = 1000;
function scaledMinutes(value: Prisma.JsonValue | undefined, allowZero = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (!allowZero && value === 0) ||
      Number(value.toFixed(3)) !== value) return null;
  const scaled = Math.round(value * minuteScale);
  return Number.isSafeInteger(scaled) ? scaled : null;
}

type TeachingBalance =
  | { status: 'ready'; signedMinutes: number; openingMinutes: number; usedMinutes: number; remainingMinutes: number }
  | { status: 'pending'; reason: string };

export function teachingBalance(services: (Prisma.JsonObject | undefined)[]): TeachingBalance {
  const incomplete = { status: 'pending', reason: '课时记录不完整' } as const;
  if (!services.length) return { status: 'pending', reason: '待关联授课服务' };
  if (services.some(s => s?.sharedTeachingService === true))
    return { status: 'pending', reason: '同一授课服务关联了多笔订单，已用课时尚未分单' };

  const signedHours = services[0]?.signedTeachingHours;
  if (!wholeNumber(signedHours, 1)) return { status: 'pending', reason: '缺少可核实的签约课时' };
  const signedMinutes = signedHours * 60;
  let agreed = 0;
  let opening = 0;
  let used = 0;
  for (const service of services) {
    if (service?.serviceType !== 'teaching' || service.sharedTeachingService !== false ||
        service.signedTeachingHours !== signedHours) return incomplete;
    const time = service.teachingTime;
    if (!isFeedbackObject(time) || !Array.isArray(service.lessons)) return incomplete;
    const total = scaledMinutes(time.totalMinutes);
    const before = scaledMinutes(time.openingMinutes, true);
    if (total === null || before === null) return incomplete;

    let serviceUsed = before;
    const ids = new Set<string>();
    for (const lesson of service.lessons) {
      if (!isFeedbackObject(lesson)) return incomplete;
      if (lesson.voided === true) continue;
      const duration = scaledMinutes(lesson.minutes);
      if (typeof lesson.id !== 'string' || !lesson.id || ids.has(lesson.id) || duration === null) return incomplete;
      ids.add(lesson.id);
      serviceUsed += duration;
    }
    if (serviceUsed > total) return { status: 'pending', reason: '已授课时超过服务总课时' };
    agreed += total;
    opening += before;
    used += serviceUsed;
  }
  if (signedMinutes * minuteScale !== agreed)
    return { status: 'pending', reason: '签约课时与关联授课服务的总课时不一致' };
  return { status: 'ready', signedMinutes, openingMinutes: opening / minuteScale,
    usedMinutes: used / minuteScale, remainingMinutes: (agreed - used) / minuteScale };
}
