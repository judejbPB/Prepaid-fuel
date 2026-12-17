// Validation messages are part of the API: the web apps show them and server/src/i18n.ts translates them word
// for word. These pin the wording across zod versions (zod 4 changed every default message).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import '../src/validation.js';
import { localizeValidation } from '../src/i18n.js';

const msg = (schema: z.ZodTypeAny, value: unknown) => {
  const r = schema.safeParse(value);
  if (r.success) throw new Error('expected a validation error');
  return r.error.issues[0].message;
};

describe('validation messages', () => {
  it('keeps the wording the translations expect', () => {
    expect(msg(z.object({ password: z.string() }), {})).toBe('Required');
    expect(msg(z.string(), 5)).toBe('Expected string, received number');
    expect(msg(z.number(), 'x')).toBe('Expected number, received string');
    expect(msg(z.number(), null)).toBe('Expected number, received null');
    expect(msg(z.array(z.string()), {})).toBe('Expected array, received object');
    expect(msg(z.object({}), [])).toBe('Expected object, received array');
    expect(msg(z.boolean(), 'yes')).toBe('Expected boolean, received string');
    expect(msg(z.coerce.number(), 'abc')).toBe('Expected number, received nan');
    expect(msg(z.number().int(), 1.5)).toBe('Expected integer, received float');
    expect(msg(z.string().min(3), 'ab')).toBe('String must contain at least 3 character(s)');
    expect(msg(z.string().max(2), 'abc')).toBe('String must contain at most 2 character(s)');
    expect(msg(z.string().length(4), 'abc')).toBe('String must contain exactly 4 character(s)');
    expect(msg(z.array(z.number()).max(1), [1, 2])).toBe('Array must contain at most 1 element(s)');
    expect(msg(z.array(z.number()).min(1), [])).toBe('Array must contain at least 1 element(s)');
    expect(msg(z.number().min(1), 0)).toBe('Number must be greater than or equal to 1');
    expect(msg(z.number().positive(), 0)).toBe('Number must be greater than 0');
    expect(msg(z.number().nonnegative(), -1)).toBe('Number must be greater than or equal to 0');
    expect(msg(z.number().max(10), 11)).toBe('Number must be less than or equal to 10');
    expect(msg(z.enum(['diesel', 'gasoline']), 'kerosene')).toBe("Invalid enum value. Expected 'diesel' | 'gasoline', received 'kerosene'");
    expect(msg(z.string().email(), 'nope')).toBe('Invalid email');
    expect(msg(z.string().regex(/^\d+$/), 'x')).toBe('Invalid input');
    expect(msg(z.union([z.string(), z.number()]), true)).toBe('Invalid input');
    const action = z.discriminatedUnion('action', [z.object({ action: z.literal('accept') }), z.object({ action: z.literal('reverse') })]);
    expect(msg(action, { action: 'delete' })).toBe("Invalid discriminator value. Expected 'accept' | 'reverse'");
  });

  it('keeps our own messages as written', () => {
    expect(msg(z.record(z.string(), z.number()).refine((o) => Object.keys(o).length <= 1, 'Too many entries'), { a: 1, b: 2 })).toBe('Too many entries');
    const pw = z.string().superRefine((p, c) => { if (p.length < 10) c.addIssue({ code: 'custom', message: 'Use at least 10 characters' }); });
    expect(msg(pw, 'short')).toBe('Use at least 10 characters');
  });

  it('translates every one of them into French', () => {
    const cases: [z.ZodTypeAny, unknown][] = [
      [z.object({ a: z.string() }), {}], [z.string(), 5], [z.coerce.number(), 'abc'], [z.number().int(), 1.5],
      [z.string().min(3), 'ab'], [z.string().max(2), 'abc'], [z.string().length(4), 'abc'], [z.array(z.number()).max(1), [1, 2]],
      [z.array(z.number()).min(1), []], [z.number().min(1), 0], [z.number().positive(), 0], [z.number().max(10), 11],
      [z.enum(['diesel', 'gasoline']), 'x'], [z.string().email(), 'x'], [z.string().regex(/^\d+$/), 'x'],
      [z.discriminatedUnion('action', [z.object({ action: z.literal('a') }), z.object({ action: z.literal('b') })]), {}],
    ];
    for (const [schema, value] of cases) {
      const english = msg(schema, value);
      expect(localizeValidation(english, 'fr'), english).not.toBe(english);
    }
    expect(localizeValidation('Expected integer, received float', 'fr')).toBe('Type attendu : nombre entier, reçu : nombre décimal');
  });
});
