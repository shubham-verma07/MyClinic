import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { NullablePhone, NullableText, PatchText } from './validators.js';

class Sample {
  @PatchText(2, 10) name?: string;
  @NullableText(5) city?: string | null;
  @NullablePhone() phone?: string | null;
}
const check = (input: object) => {
  const dto = plainToInstance(Sample, input);
  return { dto, invalid: validateSync(dto).map((e) => e.property) };
};

describe('field validators', () => {
  it('treats an absent field as unchanged', () => expect(check({}).invalid).toEqual([]));
  it('rejects null for a required column', () => expect(check({ name: null }).invalid).toEqual(['name']));
  it('trims before measuring length', () => expect(check({ name: '   a   ' }).invalid).toEqual(['name']));
  it('clears an optional field with an empty string', () => expect(check({ city: '  ' }).dto.city).toBeNull());
  it.each([
    ['98765 43210', '+919876543210'], ['+91 98765-43210', '+919876543210'], ['+14155550123', '+14155550123'], ['', null],
  ])('normalizes phone %j to %j', (input, expected) => {
    const { dto, invalid } = check({ phone: input });
    expect(invalid).toEqual([]);
    expect(dto.phone).toBe(expected);
  });
  it.each(['12345', 'abc', '+0123456789', 42])('rejects phone %j', (phone) => expect(check({ phone }).invalid).toEqual(['phone']));
});
