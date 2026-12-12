/** Maps the many codes a data source may use for one franchise onto the code the game uses. */
export function normalizeTeamCode(code: string): string {
  if (!code) return '';
  const c = code.toUpperCase().trim();
  if (['WSH', 'WAS'].includes(c)) return 'WAS';
  if (['KAN', 'KC', 'KCC'].includes(c)) return 'KC';
  if (['SFO', 'SF'].includes(c)) return 'SF';
  if (['GNB', 'GB'].includes(c)) return 'GB';
  if (['NWE', 'NE', 'NEP'].includes(c)) return 'NE';
  if (['NOR', 'NO'].includes(c)) return 'NO';
  if (['TAM', 'TB', 'TBB'].includes(c)) return 'TB';
  if (['LVR', 'LV', 'RAI'].includes(c)) return 'LV';
  if (['LAC', 'SD', 'SDG'].includes(c)) return 'LAC';
  if (['LAR', 'LA', 'RAM', 'STL'].includes(c)) return 'LAR';
  if (['JAX', 'JAC'].includes(c)) return 'JAX';
  return c;
}
