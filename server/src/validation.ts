// Validation messages in the wording the API has always sent. zod 4 rewrote its default messages; the web apps
// show these to people and server/src/i18n.ts translates them word for word (ZOD_EXACT, ZOD_RULES), so we keep
// one stable English wording here instead of depending on zod's. Messages written on a schema ('Too many
// entries', password rules) take precedence over this and are kept as written.
import { z } from 'zod';

/** zod 3's names for what was received, which the French translation knows. */
function received(input: unknown): string {
  if (input === null) return 'null';
  if (Array.isArray(input)) return 'array';
  if (input instanceof Date) return 'date';
  if (typeof input === 'number') {
    if (Number.isNaN(input)) return 'nan';
    return Number.isInteger(input) ? 'number' : 'float';
  }
  return typeof input;
}

const quote = (v: unknown) => (typeof v === 'string' ? `'${v}'` : String(v));

export function validationMessage(issue: z.core.$ZodRawIssue): string {
  switch (issue.code) {
    case 'invalid_type': {
      if (issue.input === undefined) return 'Required';
      const expected = issue.expected === 'int' ? 'integer' : issue.expected;
      const got = received(issue.input);
      return `Expected ${expected}, received ${got === 'float' && expected !== 'integer' ? 'number' : got}`;
    }
    case 'too_small': {
      const n = String(issue.minimum);
      if (issue.origin === 'string') return `String must contain ${issue.exact ? 'exactly' : issue.inclusive ? 'at least' : 'over'} ${n} character(s)`;
      if (issue.origin === 'array' || issue.origin === 'set') return `Array must contain ${issue.exact ? 'exactly' : issue.inclusive ? 'at least' : 'more than'} ${n} element(s)`;
      if (issue.origin === 'number' || issue.origin === 'int' || issue.origin === 'bigint') return `Number must be greater than ${issue.inclusive ? 'or equal to ' : ''}${n}`;
      return 'Invalid input';
    }
    case 'too_big': {
      const n = String(issue.maximum);
      if (issue.origin === 'string') return `String must contain ${issue.exact ? 'exactly' : issue.inclusive ? 'at most' : 'under'} ${n} character(s)`;
      if (issue.origin === 'array' || issue.origin === 'set') return `Array must contain ${issue.exact ? 'exactly' : issue.inclusive ? 'at most' : 'fewer than'} ${n} element(s)`;
      if (issue.origin === 'number' || issue.origin === 'int' || issue.origin === 'bigint') return `Number must be less than ${issue.inclusive ? 'or equal to ' : ''}${n}`;
      return 'Invalid input';
    }
    case 'invalid_value':
      return `Invalid enum value. Expected ${issue.values.map(quote).join(' | ')}, received ${quote(issue.input)}`;
    case 'invalid_format':
      if (issue.format === 'email') return 'Invalid email';
      if (issue.format === 'date' || issue.format === 'datetime') return 'Invalid date';
      return 'Invalid input';
    case 'invalid_union': {
      // A discriminated union (e.g. the exception resolution's `action`) names the values it accepts.
      const options = (issue as { options?: unknown[] }).options;
      return issue.note === 'No matching discriminator' && options?.length
        ? `Invalid discriminator value. Expected ${options.map(quote).join(' | ')}`
        : 'Invalid input';
    }
    default:
      return 'Invalid input';
  }
}

z.config({ customError: validationMessage });
