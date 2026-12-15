/** Card borders measured in S19 at 2560×1440, relative to the game window. */
export function shopOverlayLayout(width: number, height: number, tockers = false) {
  const ratio = Number((width / height).toFixed(2));
  if (tockers || ratio === 1.77 || ratio === 1.78) {
    // PvP spans x=[729,2066). Tockers' Battle button shifts it to [592,1928).
    // Scale gaps with the cards so Windows display scaling cannot shift the ends.
    const scale = Math.min(height / 1440, width / 1948);
    const offset = tockers ? 688 : 551;
    const span = tockers ? 1336 : 1337;
    const gap = (span - 5 * 260) / 4;
    return {
      left: `${50 - offset * scale / width * 100}%`,
      width: `${span * scale / width * 100}%`,
      bottom: `${5 * scale / height * 100}%`,
      height: `${200 * scale / height * 100}%`,
      columnGap: `${gap / span * 100}%`,
    };
  }
  // Preserve the original PvP presets for other aspect ratios.
  const presets:Record<string,[number,number]>={'1.6':[22.1,57.8],'1.33':[16.8,69],'1.67':[23.2,55.5],'1.56':[22,58.5],'1.25':[14.6,73.5],'1.72':[24.3,53.4],'2.37':[31,39.1],'2.54':[32.6,36.2],'2.39':[31,39.1]};
  const [left,span]=presets[String(ratio)]??(ratio>1.78&&ratio<2?[26.6,48.5]:ratio>1.33&&ratio<1.5?[18,66.5]:ratio>=2.5&&ratio<=2.6?[32.1,37.1]:[25,52]);
  return {left:`${left}%`,width:`${span}%`,bottom:'1.3%',height:'13.2%'};
}
