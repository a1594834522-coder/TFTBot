export interface LeaderboardWord { text: string; x: number; y: number; width: number; height: number }
export interface LeaderboardPlayer { id: string; name: string; health: number }
export interface LeaderboardRow { id: string; x: number; y: number }
export interface LeaderboardFrame {
  width: number;
  height: number;
  strip: { x: number; y: number; width: number; height: number };
  pixels: Uint8Array;
}

export function leaderboardStrip(width: number, height: number) {
  const stripWidth = Math.min(width, Math.round(height * .36));
  const y = Math.round(height * .135);
  return { x: width - stripWidth, y, width: stripWidth, height: Math.round(height * .645) };
}

const normalize = (name: string) => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]|[丶·]/gu, '');

function oneEditApart(value: string, reference: string) {
  const a = Array.from(value), b = Array.from(reference);
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  const [short, long] = a.length > b.length ? [b, a] : [a, b];
  let edits = 0;
  for (let i = 0, j = 0; j < long.length; j++) {
    if (short[i] === long[j]) i++;
    else {
      if (++edits > 1) return false;
      if (short.length === long.length) i++;
    }
  }
  return edits === 1;
}

function rowsOf(words: LeaderboardWord[], frame: LeaderboardFrame) {
  const { width, height, strip } = frame;
  const minY = height * .15, maxY = height * .77;
  const rows: LeaderboardWord[][] = [];
  const middle = (word: LeaderboardWord) => word.y + word.height / 2;
  for (const word of [...words].sort((a, b) => middle(a) - middle(b))) {
    const y = middle(word) + strip.y;
    const right = word.x + word.width + strip.x;
    if (!normalize(word.text) || y < minY || y > maxY || right > width - height * .041) continue;
    const row = rows.at(-1);
    if (row && Math.abs(middle(row[0]) - middle(word)) <= height * .0065) row.push(word);
    else rows.push([word]);
  }
  return rows;
}

const portraitLeft = ({ width, height }: LeaderboardFrame) => width - .071 * height;
const portraitCenter = ({ width, height }: LeaderboardFrame) => width - .036 * height;
function arc(start: number, count: number) {
  return Array.from({ length: count }, (_, i) => {
    const radians = (start + i * 10) * Math.PI / 180;
    return [Math.cos(radians), Math.sin(radians)];
  });
}
const healthArc = arc(-80, 17);
const rightRim = arc(-70, 15);
const upperLeftRim = arc(185, 9);

export function portraitRows(frame: LeaderboardFrame) {
  const { height, strip, pixels } = frame;
  const center = portraitCenter(frame), scale = height / 1440;
  const candidates: Array<{ y: number; score: number }> = [];
  function offsetAt(x: number, y: number) {
    const px = Math.round(x) - strip.x, py = Math.round(y) - strip.y;
    if (px < 0 || px >= strip.width || py < 0 || py >= strip.height) return -1;
    return (py * strip.width + px) * 4;
  }
  function healthPixel(offset: number) {
    const red = pixels[offset + 2];
    return red > 145 && pixels[offset + 1] < red * .67 && pixels[offset] < red * .76;
  }
  function rimPixel(offset: number) {
    const red = pixels[offset + 2], green = pixels[offset + 1], blue = pixels[offset];
    return red >= 99 && green >= 62 && red - green >= 10 && red - green <= red * .43 &&
      green - blue >= 21 && blue <= green * .83;
  }
  function scoreArc(y: number, angles: number[][], min: number, max: number, step: number, matches: (offset: number) => boolean) {
    let score = 0;
    for (const [dx, dy] of angles) {
      for (let radius = min; radius <= max; radius += step) {
        const offset = offsetAt(center + dx * radius * scale, y + dy * radius * scale);
        if (offset < 0 || !matches(offset)) continue;
        score++;
        break;
      }
    }
    return score;
  }
  function hasColor(y: number) {
    let colored = 0;
    for (const dx of [-14, 0, 14]) for (const dy of [-14, 0, 14]) {
      const offset = offsetAt(center + dx * scale, y + dy * scale);
      if (offset < 0) continue;
      const [blue, green, red] = pixels.subarray(offset, offset + 3);
      if (Math.max(blue, green, red) - Math.min(blue, green, red) > 24 && ++colored >= 2) return true;
    }
    return false;
  }
  const firstY = Math.round(height * .16), lastY = height * .755;
  const step = Math.max(1, Math.round(2 * scale));
  for (let y = firstY; y < lastY; y += step) {
    const score = scoreArc(y, healthArc, 28, 34, 2, healthPixel);
    if (score >= 13) candidates.push({ y, score });
  }
  const centers: number[] = [];
  const nearCenter = (y: number) => centers.some(other => Math.abs(other - y) < height * .045);
  function addCenters(rows: Array<{ y: number; score: number }>) {
    for (const { y } of rows.sort((a, b) => b.score - a.score)) {
      if (!nearCenter(y)) centers.push(y);
    }
  }
  addCenters(candidates);
  if (centers.length > 7) return [];
  if (centers.length < 7) {
    const rimCandidates: Array<{ y: number; score: number }> = [];
    for (let y = firstY; y < lastY; y += step) {
      if (nearCenter(y)) continue;
      // A low-health opponent may have no red pixels on the right arc.
      // Check both sides of the smaller gold rim and reject grayscale eliminated portraits.
      const right = scoreArc(y, rightRim, 36, 43, 1, rimPixel);
      if (right < 9) continue;
      const left = scoreArc(y, upperLeftRim, 36, 43, 1, rimPixel);
      if (left >= 6 && hasColor(y)) rimCandidates.push({ y, score: right + left });
    }
    const healthCenters = centers.length;
    addCenters(rimCandidates);
    if (centers.length > 7) centers.length = healthCenters;
  }
  return centers.sort((a, b) => a - b);
}

/** Tile just the visible name strips so the OCR engine does not consume game art. */
export function leaderboardTextFrame(frame: LeaderboardFrame, centers = portraitRows(frame)) {
  if (!centers.length) return null;
  const rowHeight = Math.round(frame.height * .041);
  const gap = Math.max(8, Math.round(rowHeight / 3));
  const width = frame.strip.width - Math.round(frame.height * .045);
  const height = (rowHeight + gap) * centers.length;
  const pixels = Buffer.alloc(width * height * 4);
  const stride = frame.strip.width * 4;
  const sources = centers.map(y => Math.round(y - rowHeight / 2) - frame.strip.y);
  sources.forEach((source, i) => {
    for (let row = 0; row < rowHeight; row++) {
      const start = (source + row) * stride;
      pixels.set(frame.pixels.subarray(start, start + width * 4), ((rowHeight + gap) * i + row) * width * 4);
    }
  });
  return {
    width, height, pixels,
    map(words: LeaderboardWord[], scale: number) {
      return words.flatMap(word => {
        const center = (word.y + word.height / 2) / scale;
        const index = Math.floor(center / (rowHeight + gap));
        const rowOffset = index * (rowHeight + gap);
        if (sources[index] === undefined || center - rowOffset > rowHeight) return [];
        return [{ ...word, x: word.x / scale, y: word.y / scale - rowOffset + sources[index],
          width: word.width / scale, height: word.height / scale }];
      });
    },
  };
}

function signature(frame: LeaderboardFrame, y: number) {
  const { strip, pixels, height } = frame;
  const x = portraitCenter(frame);
  const values: number[] = [];
  for (let row = -3; row <= 3; row++) for (let col = -3; col <= 3; col++) {
    const px = Math.round(x + col * height / 320) - strip.x;
    const py = Math.round(y + row * height / 320) - strip.y;
    const offset = (py * strip.width + px) * 4;
    if (px < 0 || px >= strip.width || py < 0 || py >= strip.height || pixels[offset + 3] === undefined) return null;
    values.push(pixels[offset], pixels[offset + 1], pixels[offset + 2]);
  }
  return values;
}
function distance(a: number[], b: number[]) {
  return a.reduce((sum, value, i) => sum + (value - b[i]) ** 2, 0) / (a.length * 255 ** 2);
}

export class LeaderboardIdentity {
  private portraits = new Map<string, number[]>();
  private healthEvidence = new Map<string, { health: number; sample: number[] }>();
  private remainingEvidence: { id: string; sample: number[] } | null = null;
  private lobby = '';

  canTrack(players: LeaderboardPlayer[], lobby: string) {
    return lobby === this.lobby && players.some(player => this.portraits.has(player.id));
  }

  track(frame:LeaderboardFrame,players:LeaderboardPlayer[],lobby:string,centers?: number[]):LeaderboardRow[] {
    if(lobby!==this.lobby)return [];
    const faces=[...this.portraits].filter(([id])=>players.some(p=>p.id===id));
    if(!faces.length)return [];
    const matches=new Map<string,number[]>();
    for(const y of centers ?? portraitRows(frame)){
      const sample=signature(frame,y);
      if(!sample)continue;
      const scores=faces.map(([id,face])=>({id,score:distance(sample,face)})).sort((a,b)=>a.score-b.score);
      const first=scores[0];
      if(!first || first.score>=.009 || (scores[1]?.score??1)-first.score<=.012)continue;
      const list=matches.get(first.id)??[];
      list.push(y);matches.set(first.id,list);
    }
    return [...matches].filter(([,ys])=>ys.length===1).map(([id,[y]])=>({
      id,x:portraitLeft(frame)/frame.width,y:(y+frame.height*.023)/frame.height,
    }));
  }

  read(words: LeaderboardWord[], frame: LeaderboardFrame, players: LeaderboardPlayer[], lobby: string,
    portraits = portraitRows(frame)): LeaderboardRow[] {
    if (lobby !== this.lobby) {
      this.lobby = lobby;
      this.portraits.clear();
      this.healthEvidence.clear();
      this.remainingEvidence = null;
    }
    const candidates = new Map<string, number[]>();
    if (!portraits.length) {
      this.healthEvidence.clear();
      this.remainingEvidence = null;
      return [];
    }
    const healthNames = new Map<number, LeaderboardPlayer[]>();
    for (const player of players) {
      const same = healthNames.get(player.health) ?? [];
      same.push(player);
      healthNames.set(player.health, same);
    }
    const anchors: Array<{ y: number; health: number; nearName?: LeaderboardPlayer; named: boolean }> = [];
    for (const row of rowsOf(words, frame)) {
      const { strip, width, height } = frame;
      const textY = row.reduce((sum, word) => sum + word.y + word.height / 2, 0) / row.length + strip.y;
      const y = portraits.find(center => Math.abs(center - textY) < height * .012);
      if (y === undefined) continue;
      const sorted = row.sort((a, b) => a.x - b.x);
      const nameWords = sorted.filter(word => word.x + word.width + strip.x < width - height * .087);
      const name = normalize(nameWords.map(word => word.text).join(''));
      const right = nameWords.at(-1);
      const healthWord = sorted.find(word => /^\d{1,3}$/.test(word.text) &&
        word.x + strip.x >= width - height * .102 && word.x + word.width + strip.x >= width - height * .071);
      const inNameColumn = right && right.x + right.width + strip.x >= width - height * .155;
      const found = inNameColumn ? players.filter(player => normalize(player.name) === name) : [];
      if (found.length === 1) {
        const same = candidates.get(found[0].id) ?? [];
        same.push(y);
        candidates.set(found[0].id, same);
      }
      if (healthWord) {
        const health = Number(healthWord.text);
        const nearNames = inNameColumn && found.length === 0
          ? players.filter(player => oneEditApart(name, normalize(player.name))) : [];
        const nearName = nearNames.length === 1 && nearNames[0].health === health ? nearNames[0] : undefined;
        anchors.push({ y, health, nearName, named: name.length >= 3 });
      }
    }
    const resolved = new Map<string, number>();
    const used = (y: number) => [...resolved.values()].some(value => Math.abs(value - y) < frame.height * .024);
    for (const [id, values] of candidates) {
      if (values.length !== 1 || used(values[0])) continue;
      const face = signature(frame, values[0]);
      if (!face) continue;
      this.portraits.set(id, face);
      resolved.set(id, values[0]);
    }

    const aliveFaces = [...this.portraits].filter(([id]) => players.some(player => player.id === id));
    const matches = new Map<string, Array<{ y: number; score: number }>>();
    for (const y of portraits) {
      if (used(y)) continue;
      const face = signature(frame, y);
      if (!face) continue;
      const scores = aliveFaces.map(([id, sample]) => ({ id, score: distance(face, sample) })).sort((a, b) => a.score - b.score);
      const first = scores[0];
      if (first && !resolved.has(first.id) && first.score < .009 && (scores[1]?.score ?? 1) - first.score > .012) {
        const same = matches.get(first.id) ?? [];
        same.push({ y, score: first.score });
        matches.set(first.id, same);
      }
    }
    for (const [id, same] of matches) {
      if (same.length === 1 && !used(same[0].y)) resolved.set(id, same[0].y);
    }

    const healthEvidence = new Map<string, { health: number; sample: number[] }>();
    for (const { y, health, nearName, named } of anchors) {
      if (used(y)) continue;
      const matching = healthNames.get(health);
      const player = nearName ?? (!named && matching?.length === 1 && anchors.filter(anchor => anchor.health === health).length === 1 ? matching[0] : undefined);
      if (!player || resolved.has(player.id)) continue;
      const { id } = player;
      const sample = signature(frame, y);
      if (!sample || aliveFaces.some(([other, face]) => other !== id && distance(face, sample) < .018)) continue;
      const last = this.healthEvidence.get(id);
      healthEvidence.set(id, { health, sample });
      if (last?.health === health && distance(last.sample, sample) < .006) {
        this.portraits.set(id, sample);
        resolved.set(id, y);
      }
    }
    this.healthEvidence = healthEvidence;
    // A full visible list with one unmatched row can resolve one OCR miss.
    // Confirm the same portrait on a second frame before learning its identity.
    const previous = this.remainingEvidence;
    this.remainingEvidence = null;
    if (resolved.size >= 2 && portraits.length === players.length && resolved.size === players.length - 1) {
      const last = players.find(player => !resolved.has(player.id));
      const y = portraits.find(center => !used(center));
      const sample = y === undefined ? null : signature(frame, y);
      if (last && sample && y !== undefined) {
        this.remainingEvidence = { id: last.id, sample };
        if (previous?.id === last.id && distance(previous.sample, sample) < .006) {
          this.portraits.set(last.id, sample);
          resolved.set(last.id, y);
        }
      }
    }
    return [...resolved].map(([id, y]) => ({
      id, x: portraitLeft(frame) / frame.width, y: (y + frame.height * .023) / frame.height,
    }));
  }
}
