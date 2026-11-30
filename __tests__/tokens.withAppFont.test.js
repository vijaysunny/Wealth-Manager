import { withAppFont, fonts } from '../components/tokens';

describe('withAppFont (Phase 15 B2)', () => {
  test.each([
    ['700', fonts.bold],
    ['bold', fonts.bold],
    ['800', fonts.bold],
    ['900', fonts.bold],
    [700, fonts.bold],
    ['600', fonts.semibold],
    ['500', fonts.medium],
    ['400', fonts.body],
    ['normal', fonts.body],
    [undefined, fonts.body],
  ])('fontWeight %p picks %s and drops fontWeight', (weight, file) => {
    const out = withAppFont({ fontSize: 14, fontWeight: weight });
    expect(out.fontFamily).toBe(file);
    expect(out).not.toHaveProperty('fontWeight');
    expect(out.fontSize).toBe(14);
  });

  test('an existing fontFamily is untouched, fontWeight kept', () => {
    const style = { fontFamily: 'SpaceGrotesk_700Bold', fontWeight: '700' };
    expect(withAppFont(style)).toEqual(style);
  });

  test('arrays of styles are flattened, later entries win, falsy entries skipped', () => {
    const out = withAppFont([{ color: 'red', fontWeight: '700' }, null, false, [{ fontWeight: '500' }]]);
    expect(out).toEqual({ color: 'red', fontFamily: fonts.medium });
  });

  test('a fontFamily anywhere in the array wins', () => {
    expect(withAppFont([{ fontFamily: fonts.display }, { fontSize: 3 }])).toEqual({
      fontFamily: fonts.display,
      fontSize: 3,
    });
  });

  test('italic stays', () => {
    expect(withAppFont({ fontStyle: 'italic' })).toEqual({ fontStyle: 'italic', fontFamily: fonts.body });
  });

  test('null / undefined / numeric style', () => {
    expect(withAppFont(null)).toEqual({ fontFamily: fonts.body });
    expect(withAppFont(undefined)).toEqual({ fontFamily: fonts.body });
    expect(withAppFont(12)).toEqual({ fontFamily: fonts.body });
  });
});
