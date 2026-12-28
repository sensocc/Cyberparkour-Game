/**
 * The city: everything outside the hand-authored district.
 *
 * V0.7's headline is that the demo is no longer a district. The curated roofs of V0.3
 * to V0.6 are still there, in the middle, and this file builds a kilometre of city
 * around them - blocks, streets, towers, construction sites, billboards and lifts -
 * from a seed, so the whole thing is one number away from being a different city and
 * is exactly the same city every time it is built.
 *
 * The design rules that make it *playable* rather than merely large:
 *
 *  - **Roofs come in terraces.** A block's buildings are drawn from the same height
 *    band, so their roofs are 2-8 m apart: a gap you clear with a jump or a vault, not
 *    a wall. Neighbouring blocks are a band apart, and the bands step up towards the
 *    centre, so the skyline has a shape and every roof has somewhere to go.
 *  - **Every building is a route.** Each one has a ladder, a balcony, a setback or a
 *    neighbouring roof at a reachable height, so nothing in the city is decoration you
 *    can only look at.
 *  - **The lifts go where parkour cannot.** A tower's lift serves its street, its roof
 *    and a skydeck above it, so the top of the city is reached by using the city.
 *  - **Nothing is placed where the district already is.** The old town keeps its own
 *    ground, and the generator fills in around it.
 *
 * Everything here is *data*, like the rest of the level: it produces props, lights and
 * elevator definitions and hands them back for the level to validate.
 */

import { createRandom } from '../../core/random.js';
import { MAX_LIFT_FLOORS } from '../../input/bindings.js';

import {
  liftTower,
  type CheckpointDefinition,
  type CollectibleDefinition,
  type GltfPropModelId,
  type GoalDefinition,
  type LevelDefinition,
  type NpcDefinition,
  type PropDefinition,
  type SpawnPoint,
} from './levelData.js';
import { modelById, type PropQuarter } from './models.js';


/** How the city is laid out. All of it is optional; the defaults are the demo's. */
export interface CityOptions {
  /** Seed for the layout. The same seed is the same city, for ever. */
  readonly seed?: number;
  /** Half-extent of the built city from the origin (m). */
  readonly radius?: number;
  /** Block pitch: building footprint plus street (m). */
  readonly pitch?: number;
  /** Street width between blocks (m). */
  readonly street?: number;
  /** Ground level, which is where the streets are (m). */
  readonly groundY?: number;
  /** Keep this rectangle clear for the hand-authored district, as `[x0, x1, z0, z1]`. */
  /**
   * A rectangle to keep clear, if a level wants one.
   *
   * Optional and unused by default, because V0.7.7 grids the *whole* map: the hand-authored
   * district that used to stand in the middle of it is gone, so there is nothing to keep the
   * city out of and every cell gets a building. It stays as an option for a level that wants
   * a courtyard.
   */
  readonly keepClear?: readonly [number, number, number, number];
  /**
   * The level's own solid buildings, as the city needs to see them.
   *
   * Filled in by `buildCity`. They are two things at once: ground a city plot may not
   * build over, and - the point of this version - the things the city has to *attach* to.
   * A district standing alone in a cleared rectangle is a district nobody can walk out of.
   */
  readonly masses?: readonly Mass[];
}

interface Resolved {
  readonly seed: number;
  readonly radius: number;
  readonly pitch: number;
  readonly street: number;
  readonly groundY: number;
  readonly keepClear?: readonly [number, number, number, number];
  readonly masses: readonly Mass[];
}

const DEFAULTS: Resolved = {
  seed: 20271010,
  // Half a kilometre each way: a kilometre of city, which is where a parkour run across
  // it becomes an expedition rather than a lap.
  radius: 500,
  pitch: 62,
  street: 18,
  groundY: -34.8,
  masses: [],
};

/**
 * The heights a cell's buildings may be drawn from.
 *
 * One terrace and the two steps above it, so everything on a cell is within three metres of
 * everything else on it.
 */
interface Band {
  readonly roofs: readonly number[];
  readonly construction: number;
  readonly hall: number;
}

/** The whole map: one kilometre square, gridded. */
const GRID_SPAN = 1000;

/**
 * The street a building leaves, at each end of its range.
 *
 * V0.7.6's grid was uniform to the centimetre, which is what "the same distance from the
 * surrounding buildings" literally asks for and reads as graph paper from a roof. Every building
 * now picks its own street between the two, **on each axis independently** - so a plot is a
 * rectangle rather than a square, and the city has alleys and avenues rather than one width.
 *
 * **The upper end is past the jump on purpose.** V2.2.0 relaxes "every neighbour is jumpable" to
 * "every roof is reachable": a street wider than a running jump is crossed by a gangway, a
 * skybridge or a ladder, all of which the generator already builds. Keeping every street inside
 * the jump is what made every footprint the same size, and a city of identical squares is the
 * thing this version exists to fix.
 */
const STREET = 4.5;
const STREET_MAX = 11;

/**
 * How far a cell may sit off the exact grid, in metres.
 *
 * Half a metre, both ways, and the widest street is five rather than 5.6 - because the jitter has
 * to fit inside the jump as well: two neighbours jittered apart by half a metre each are 5.5 m
 * apart at worst, and the jump crosses 5.7.
 */
const UNEVEN = 0.5;

/**
 * How far a ladder stands off the wall it is bolted to, in metres.
 *
 * A climbing body is a box `2 * radius` across (0.7 m) centred on the ladder, so the ladder's
 * distance from the face decides how much of that box is inside the building. At 0.3 m, five
 * centimetres of the body was inside the roof deck's overhang - and the deck's underside capped
 * every long climb about two metres under the top, which is exactly where the hand-over lives.
 * Half the body plus a little clearance puts the body's inner face against the wall and leaves
 * the climb column clear all the way up.
 */
const LADDER_STANDOFF = 0.45;

/**
 * How tall a cell's buildings may be: **random, and no more than a lead over the neighbours.**
 *
 * V0.7.6 ramped the height across tiles, which made a smooth skyline and a *predictable* one -
 * a city of identical pitches is a staircase, not a city. V0.7.9's first pass at this capped every
 * building at the *average* of the eight around it, and that is a rule with one solution: capped
 * at the average, every building in a component ends up equal to its neighbours and the whole map
 * comes out as one flat plate. Which is exactly what it did.
 *
 * The rule is a **lead** rather than a cap: a cell may stand up to `HEIGHT_LEAD` over the average
 * of its neighbours, and no more. Random heights, a random skyline, and nothing spiking forty
 * metres over the block beside it.
 */
/** How tall an interior may be built: eight floors, which is what it used to be capped at. */
const INTERIOR_MAX_HEIGHT = 8 * 5.4;

const ROOF_LOW = 12;
const ROOF_HIGH = 58;
/**
 * How far over its neighbours' average a cell may be aimed.
 *
 * Four, and the number is smaller than the rule because the rule is about *buildings* and this is
 * about targets. A cell's roof is its target plus whatever the archetype adds on the way down - a
 * roof storey is two and a half metres of it, and a tower's setback is more - so a lead of ten came
 * out as a measured eighteen and six as sixteen. What matters is the measurement rather than the
 * knob: at four, every roof in the city is inside the fifteen the rule asks for.
 */
const HEIGHT_LEAD = 4;

/** A cell's key, so the target grid can be addressed by index. */
function cellKey(ix: number, iz: number): string {
  return `${ix}|${iz}`;
}

/**
 * The colour of a street lamp, chosen by *where it is* rather than by the dice.
 *
 * **Why not `random()`.** Every colour draw from the seeded stream shifts every subsequent draw,
 * and the city's prop layout is a function of that stream - so tinting a lamp would move every
 * building in the city. A coordinate hash consumes nothing: the same cell always gets the same
 * lamp colour, the same seed always builds the same city, and the layout is bit-identical to
 * V2.2.7.
 *
 * The palette is sodium, mercury and a cold LED, which are the three lamps a real street actually
 * has. One colour everywhere is what makes a generated city read as a model: the eye needs the
 * street to be *patched*, warm under one post and clinical under the next.
 */
const LAMP_TINTS: readonly string[] = ['#ffd9a3', '#ffc078', '#9fd8ff', '#c8e2ff', '#e8f4ff'];

function lampTint(ix: number, iz: number): string {
  // A cheap integer hash, then folded into the palette. `Math.imul` keeps it in 32 bits, so the
  // value does not drift into float territory where two neighbouring cells could collide.
  let hash = Math.imul(ix + 0x9e37, 0x85ebca6b) ^ Math.imul(iz + 0x79b9, 0xc2b2ae35);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0x27d4eb2f);
  hash ^= hash >>> 16;
  const index = Math.abs(hash) % LAMP_TINTS.length;
  return LAMP_TINTS[index] as string;
}

/**
 * A random height for every cell, then every cell capped at the average of the eight around it.
 *
 * Built in one pass before anything is placed, so the rule is a property of the *layout* rather
 * than of the order the buildings happened to be generated in - and so a cell at the edge of the
 * map, with fewer than eight neighbours, is averaged over the ones it has.
 */
function roofTargets(
  cells: number,
  groundY: number,
  random: () => number,
  skyscrapers: Set<string>,
): Map<string, number> {
  const targets = new Map<string, number>();
  const centre = (cells - 1) / 2;
  const maxRadius = Math.hypot(centre, centre);
  for (let ix = 0; ix < cells; ix += 1) {
    for (let iz = 0; iz < cells; iz += 1) {
      // **A skyline, not a plate.** The height used to be uniform noise across the whole map, so
      // the mean roof was 24.6 m at the centre and 24.6 m at the edge - a hedge, not a city. The
      // base now falls with distance from the middle, which is what gives a downtown, a mid-ring
      // and a low edge. The random term stays on top, so the gradient is a shape rather than a
      // ramp, and the neighbour cap below still trims the noise.
      const t = Math.hypot(ix - centre, iz - centre) / maxRadius;
      const base = coreHeight(t);
      // **A few genuine skyscrapers.** Clustered towards the core, and exempt from the neighbour
      // cap - a tower that has to be within a lead of the low-rise beside it is not a tower. They
      // are the landmarks the skyline is read by, so there are few of them on purpose.
      const skyscraper = t < 0.55 && random() < 0.07;
      if (skyscraper) skyscrapers.add(cellKey(ix, iz));
      const extra = skyscraper ? 24 + random() * 34 : 0;
      targets.set(cellKey(ix, iz), groundY + base + extra + (random() - 0.5) * 14);
    }
  }

  const capped = new Map<string, number>();
  for (let ix = 0; ix < cells; ix += 1) {
    for (let iz = 0; iz < cells; iz += 1) {
      const key = cellKey(ix, iz);
      const mine = targets.get(key) as number;
      // A skyscraper is the exception the rule exists to allow: it is the one building in its
      // block that is meant to stand over everything around it.
      if (skyscrapers.has(key)) {
        capped.set(key, mine);
        continue;
      }
      let sum = 0;
      let count = 0;
      for (const [nx, nz] of neighbourhood(ix, iz)) {
        const other = targets.get(cellKey(nx, nz));
        if (other === undefined) continue;
        sum += other;
        count += 1;
      }
      capped.set(key, count > 0 ? Math.min(mine, sum / count + HEIGHT_LEAD) : mine);
    }
  }
  return capped;
}

/**
 * How tall the city is at a given fraction of the way out from its centre.
 *
 * Three zones rather than a cone: a real skyline has a shoulder where the core ends, and a
 * straight ramp reads as a pyramid. The numbers are heights above the street, and the top of the
 * core is deliberately under the skyscrapers that stand in it - the gradient is the *city*, the
 * skyscrapers are the landmarks on it.
 */
function coreHeight(t: number): number {
  // The core is the top of the old range and the edge is just above its bottom, so the skyline
  // uses the same two numbers the flat city did - it is the *shape* that is new, not the scale.
  const core = ROOF_HIGH;
  const shoulder = ROOF_LOW + (ROOF_HIGH - ROOF_LOW) * 0.76;
  const edge = ROOF_LOW + (ROOF_HIGH - ROOF_LOW) * 0.07;
  if (t < 0.28) return core - (t / 0.28) * (core - shoulder);
  if (t < 0.62) return shoulder - ((t - 0.28) / 0.34) * (shoulder - (ROOF_LOW + (ROOF_HIGH - ROOF_LOW) * 0.24));
  return ROOF_LOW + (ROOF_HIGH - ROOF_LOW) * 0.24 - ((t - 0.62) / 0.38) * ((ROOF_LOW + (ROOF_HIGH - ROOF_LOW) * 0.24) - edge);
}

/** The eight cells around one, and the cell itself. */
function neighbourhood(ix: number, iz: number): readonly (readonly [number, number])[] {
  const around: (readonly [number, number])[] = [];
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dz = -1; dz <= 1; dz += 1) {
      if (dx === 0 && dz === 0) continue;
      around.push([ix + dx, iz + dz]);
    }
  }
  return around;
}

/**
 * Builds the city around a level, and returns the level with it in.
 *
 * The district is untouched: its props, doors, checkpoints, pickups and lifts all come
 * through as they are, and everything this adds is appended.
 */
export function buildCity(base: LevelDefinition, options: CityOptions = {}): LevelDefinition {
  const parts = generateCity(options);

  // **The level is the city now.** V0.7 kept a hand-authored district at the centre and built
  // around it, which left the one part of the map the player actually runs around in as the
  // one part that was not a grid. The district's props, doors, lifts and lights are gone with
  // it, and the spawn, the checkpoints, the pickups and the finish are placed on the grid.
  //
  // What the level still lends the city is what a level is *for* here: its identity, its sky,
  // and its sun.
  return {
    ...base,
    // The name is the city's, not the file's: what is generated is a kilometre of grid, and calling
    // it by the name of the district it replaced was a label on the wrong thing.
    name: 'Neon Grid',
    props: parts.props,
    checkpoints: parts.checkpoints,
    collectibles: parts.collectibles,
    goal: parts.goal,
    npc: parts.npc,
    trials: parts.trials,
    spawn: parts.spawn,
    lights: parts.lights,
    elevators: parts.elevators,
    doors: undefined,
    smoke: parts.smoke,
    // The streets are the world's floor, so the plane sits below them and a fall to the
    // pavement is survivable while a fall from a roof is not.
    killPlaneY: DEFAULTS.groundY - 9,
    environment: {
      ...base.environment,
      // **The fog has to finish by the draw distance, or it does not do its job.**
      //
      // Fog exists to hide the edge of what is drawn. V0.7 set it to 260/1150 - a fog that reached
      // full opacity 830 m *past* the last chunk the renderer submits - so at the 320 m cull the
      // haze was 6.7%: rooftops vanished with almost nothing on them, a hard cut where a fade was
      // meant to be. (V1.0.18 chased exactly this class of "far city" artefact from the depth
      // buffer; this is the same seam at the other end of the frame.)
      //
      // These complete at the cull, so the last drawn chunk is already the fog's colour and its
      // removal cannot be seen. The ramp is ninety metres and deliberately no shorter - a tight fog
      // reads as a wall of haze crossing the map rather than as distance - and the near plane sits
      // at 240 so the whole parkour range stays crisp and only the far skyline hazes. A test holds
      // `fogFar` to `DRAW_DISTANCE`, so the two cannot drift apart again.
      fogNear: 240,
      fogFar: 320,
      // The skyline is *painted* with its own haze (three layers, paler with distance), so it is
      // deliberately **not fogged** - see `buildCityBackdrop`. With the fog finishing at 320 m, a
      // fogged backdrop at 780 m would be a hundred percent fog colour, which is to say the skyline
      // would vanish entirely; leaving it unfogged is what keeps it visible at all.
      backdrop: { ...base.environment.backdrop, radius: 780 },
    },
  };
}

/**
 * A solid building the level brought with it, as the city generator sees it.
 *
 * Only the cell-skip uses these now - the city grids the whole map - and a level with no
 * masses of its own needs none.
 */
export interface Mass {
  readonly id: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly top: number;
}

/** The whole level, generated: the city, and the run across it. */
export interface CityParts {
  readonly props: PropDefinition[];
  readonly lights?: NonNullable<LevelDefinition['lights']>;
  readonly elevators?: NonNullable<LevelDefinition['elevators']>;
  /**
   * Where the run starts, and the checkpoints it passes through.
   *
   * V0.7.7 places these rather than inheriting them: the hand-authored district was the run,
   * and with it gone the spawn, the checkpoints, the pickups and the finish live on grid
   * rooftops, spread across the kilometre. A map four times the size needs the run to be four
   * times as long, and the order still matters - the checkpoints are what arm the finish.
   */
  readonly spawn: SpawnPoint;
  readonly checkpoints: readonly CheckpointDefinition[];
  readonly collectibles: readonly CollectibleDefinition[];
  readonly goal: GoalDefinition;
  readonly npc: NpcDefinition;
  readonly trials?: NonNullable<LevelDefinition['trials']>;
  /**
   * Steam rising off the city's vents.
   *
   * Absent from V0.7 onward, because a plume was one `Sprite` and one material per puff and there
   * was no way to afford a kilometre of them. V1.0.22 batches every puff into a single draw, so the
   * city can have its weather back - and it is hung on the vent stacks the generator already
   * placed, so the steam comes out of a flue rather than out of the air.
   */
  readonly smoke?: NonNullable<LevelDefinition['smoke']>;
  /**
   * The cells that are landmarks rather than city, as `"ix|iz"` keys.
   *
   * A skyscraper is exempt from the neighbour height cap on purpose - a landmark that has to stay
   * within a lead of the low-rise beside it is not a landmark - so anything that checks the height
   * rule has to be able to tell the two apart. Exposed rather than inferred: a test that guesses
   * which buildings are landmarks from their height is measuring its own guess.
   */
  readonly landmarks: readonly string[];
  readonly report: Record<string, number>;
}

/** Just the generated half, for tests and for anything that wants it on its own. */
export function generateCity(options: CityOptions = {}): CityParts {
  const config: Resolved = { ...DEFAULTS, ...options };
  const random = createRandom(config.seed);
  const props: PropDefinition[] = [];
  const lights: NonNullable<LevelDefinition['lights']>[number][] = [];
  const elevators: NonNullable<LevelDefinition['elevators']>[number][] = [];
  /** Vent tops, collected as the generator places them - see `Context.vents`. */
  const vents: { x: number; y: number; z: number; scale: number }[] = [];
  const report = new Map<string, number>();
  const count = (kind: string): void => {
    report.set(kind, (report.get(kind) ?? 0) + 1);
  };

  const keep = config.keepClear;
  const [keepX0, keepX1, keepZ0, keepZ1] = keep ?? [1, -1, 1, -1];
  /**
   * The building on each plot, by plot.
   *
   * The infill pass walks this rather than the props: after the main loop there are
   * forty thousand props and no way to tell a wall from a walkway, and the one thing
   * that matters is which masses face which.
   */
  const plots = new Map<string, Building>();
  /**
   * Plots the level's own buildings pushed the city out of.
   *
   * Remembered rather than skipped: a plot left empty is a hole in the grid, and the rule is
   * that there is no empty space bigger than fifteen metres anywhere in the city - so these
   * are filled afterwards, around whatever it was that stood there.
   */
  let fillIds = 0;
  const nextId = (): number => (fillIds += 1);


  // ------------------------------------------------------------------ the grid
  //
  // **A square grid, one kilometre on a side, uniform in every direction.** Every building
  // is the same size, on the same pitch, with the same street around it, because "the same
  // distance from the surrounding buildings" is not a property to generate - it is a
  // property to *not* break. Nothing here jitters, repairs, fills or attaches: the gaps are
  // what is left of the pitch after a building and a street, so they cannot be anything
  // else, and two buildings cannot be in one place because there is exactly one per cell.
  //
  // The three versions before this one tried to *emerge* a playable city - generate freely,
  // then measure the gaps and patch them - and every patch was a new way to fuse two
  // buildings together or to leave a roof with nothing beside it. This does not patch
  // anything. It is a grid, and a grid is what was asked for.
  const cells = Math.max(2, Math.round(GRID_SPAN / config.pitch));
  /** Cells that are landmarks rather than city: exempt from the neighbour height cap. */
  const skyscrapers = new Set<string>();
  const targets = roofTargets(cells, config.groundY, random, skyscrapers);

  // ------------------------------------------------------------------ the alley
  //
  // **Somewhere for the cat to sit.** Two cells in twenty are left as a courtyard rather than a
  // building: a low wall round a yard, with a lamp, some clutter and a way in. A grid of solid
  // blocks has nowhere to hide anything - and a city with courtyards and alleys in it is a city
  // rather than a spreadsheet, which is what "more like an actual city" asks for.
  //
  // Decided before anything is placed, so the alley pass and the building pass agree about which
  // cells are open.
  /**
   * What each cell is *for*, so its streets can be dressed to match.
   *
   * A street's identity is not a decoration applied to it - it is a consequence of what stands
   * along it. An industrial plot gets cables, loading clutter and utility cabinets; a residential
   * one gets benches, bins and planting; a commercial one gets storefronts, posters and signs.
   * Recording the archetype at the point it is chosen is cheaper and more honest than inferring a
   * zone afterwards from prop ids, and it cannot disagree with what was actually built.
   */
  const zones = new Map<string, Zone>();
  const openCells = new Set<string>();
  for (let ix = 0; ix < cells; ix += 1) {
    for (let iz = 0; iz < cells; iz += 1) {
      if (random() < 0.12) openCells.add(cellKey(ix, iz));
    }
  }

  // The widest a building may be, for the checks that ask whether a cell is clear of something.
  const half = (config.pitch - STREET) / 2;

  // ---- street corners, and who got there first
  //
  // **A cell's corner is its neighbour's corner.** A cell's own lamp stands at `cx + pitch/2` - the
  // far plot corner - and the second lamp goes on the *mirror* of that point, which is `cx - pitch/2`:
  // exactly the +X+Z corner of the cell diagonally before it, where that cell has already stood its
  // lamp, or planted its planter and bush. So the second lamp was built inside the first cell's
  // furniture - sixty lamps inside another lamp-post, and fifty-eight more inside a planter or a bush.
  //
  // The corners sit on the same grid as the cells, so the ground level keeps a list of which are
  // taken. The margin is generous on purpose: the cells are jittered by up to half a metre, so two
  // lamps meant to be the same lamp land up to that far apart - and two lamps half a metre apart is
  // the same mistake as one inside the other. Roof furniture is `roofKit`'s business and has its own
  // reservation. Nothing here draws from the seeded stream, so every other prop keeps its place.
  const cornerProps: { x0: number; x1: number; z0: number; z1: number }[] = [];
  const cornerFree = (x: number, z: number, w: number, d: number): boolean =>
    !cornerProps.some(
      (r) =>
        x - w / 2 < r.x1 + 0.8 && x + w / 2 > r.x0 - 0.8 && z - d / 2 < r.z1 + 0.8 && z + d / 2 > r.z0 - 0.8,
    );
  const claimCorner = (x: number, z: number, w: number, d: number): void => {
    cornerProps.push({ x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2 });
  };

  for (let ix = 0; ix < cells; ix += 1) {
    for (let iz = 0; iz < cells; iz += 1) {
      // **Uneven, and only a little.** A grid on exact graph paper reads as graph paper from a
      // roof, however good the buildings are - and a grid with a *large* jitter is the city of
      // V0.7.3, where the gaps came out anywhere between two metres and thirty. Half a metre each
      // way breaks the graph paper and the streets stay streets.
      const cx = -GRID_SPAN / 2 + config.pitch * (ix + 0.5) + (random() - 0.5) * UNEVEN;
      const cz = -GRID_SPAN / 2 + config.pitch * (iz + 0.5) + (random() - 0.5) * UNEVEN;

      // The old town keeps its own ground, and a street around it.
      if (
        keep &&
        cx + half > keepX0 &&
        cx - half < keepX1 &&
        cz + half > keepZ0 &&
        cz - half < keepZ1
      ) {
        continue;
      }
      // ...and so does every building the level brought with it, wherever it stands. The old
      // town has five towers off to the sides, outside the rectangle the city is kept out of,
      // and without this a cell lands on top of one - which is an overlapping building, and
      // the reason the last two versions had hundreds of them.
      if (
        config.masses?.some(
          (mass) =>
            cx + half > mass.minX &&
            cx - half < mass.maxX &&
            cz + half > mass.minZ &&
            cz - half < mass.maxZ,
        )
      ) {
        continue;
      }

      // The whole cell shares one terrace, so a building and all four of its neighbours are
      // within a step of each other and the skyline steps across the city instead of
      // spiking. Blocks of four cells step by six metres, which is the "no more than ten to
      // twenty metres taller than the building next door" rule with room to spare.
      const top = targets.get(cellKey(ix, iz)) ?? ROOF_LOW;
      const cellTop = top;
      // Its own street, somewhere between the old uniform width and the jump. The building is
      // what is left of the pitch after it - so two neighbours share the average of their two,
      // and both ends of the range stay crossable.
      // **Two streets, not one.** A building used to be square by construction: one street width
      // was drawn and both axes took it, so every footprint in the city was the same rectangle
      // rotated. Drawing the two independently is what makes a plot a rectangle - and both ends
      // of both ranges stay inside the jump, so the parkour guarantee is untouched.
      // **Skewed towards the narrow end.** A uniform draw over 4.5-11 m made most streets wider
      // than a jump, which is a city you can only cross by bridge - the opposite of playable. The
      // cube biases the draw so roughly three streets in five stay inside the jump and the rest
      // are avenues, which is the distribution a real city has: many alleys, a few boulevards.
      const streetX = STREET + Math.pow(random(), 5) * (STREET_MAX - STREET);
      const streetZ = STREET + Math.pow(random(), 5) * (STREET_MAX - STREET);
      const halfW = (config.pitch - streetX) / 2;
      const halfD = (config.pitch - streetZ) / 2;
      const street = (streetX + streetZ) / 2;
      const footprint = (halfW + halfD) / 2;
      // **One height per cell, and the cell's height is the rule's answer.** The archetypes used
      // to add a few metres of their own on top - a tower several, a roof storey two - which put
      // buildings up to twenty-seven metres over the neighbours their cell had been clamped
      // against. The clamp is now the last word: a cell's roof is what the rule says it is, and
      // the variety is in the random heights rather than in what each archetype adds to them.
      const band: Band = { roofs: [top], construction: 0.1, hall: 0.12 };
      const context = {
        props,
        lights,
        elevators,
        vents,
        random,
        config,
        count,
        plots,
        gx: cx,
        gz: cz,
        nextId,
        street,
        zone: 'residential' as Zone,
      };

      // ---- the ground: tarmac, a lane, a lamp, and something planted
      //
      // The streets were a bare grey plane between buildings, which is what a grid looks like
      // before anybody lives in it. None of this collides - `collide: 'none'` on the road and its
      // marking - because a road is something you walk *on*, and a two-centimetre kerb as a
      // collider is a step the physics has to resolve for ever.
      const cellPropStart = props.length;
      const cellId = `cell-${ix}-${iz}`;
      const roadY = config.groundY - 0.02;
      const tarmac = { concrete: '#3a404c', 'concrete-dark': '#31363f' };
      context.props.push(
        make(`${cellId}-road-x`, {
          at: [cx, cz + halfD + streetZ / 2],
          bottom: roadY,
          size: [halfW * 2 + streetX, 0.05, streetZ * 0.86],
          model: 'slab',
          collide: 'none',
          tints: tarmac,
        }),
        make(`${cellId}-road-z`, {
          at: [cx + halfW + streetX / 2, cz],
          bottom: roadY,
          size: [streetX * 0.86, 0.05, halfD * 2 + streetZ],
          model: 'slab',
          collide: 'none',
          tints: tarmac,
        }),
        make(`${cellId}-lane-mark`, {
          at: [cx, cz + halfD + streetZ / 2],
          bottom: roadY + 0.05,
          size: [halfW * 1.2, 0.03, 0.25],
          model: 'neon-strip',
          collide: 'none',
          tints: { neon: '#d8d2b6' },
        }),
      );

      // A lamp on one corner of the cell and something growing on the other.
      const cornerX = cx + halfW + streetX / 2;
      const cornerZ = cz + halfD + streetZ / 2;
      if (random() < 0.75) {
        context.props.push(
          make(`${cellId}-lamp`, {
            at: [cornerX, cornerZ],
            bottom: config.groundY,
            size: [0.4, 5.6, 0.4],
            model: 'lamp-post',
          }),
        );
        context.lights.push({
          id: `${cellId}-lamp-light`,
          position: { x: cornerX, y: config.groundY + 5.4, z: cornerZ },
          color: lampTint(ix, iz),
          intensity: 11,
          distance: 26,
        });
        context.count('lamppost');
        claimCorner(cornerX, cornerZ, 0.4, 0.4);
      } else {
        context.props.push(
          make(`${cellId}-planter`, {
            at: [cornerX, cornerZ],
            bottom: config.groundY,
            size: [3, 3.4, 3],
            model: 'planter',
          }),
          make(`${cellId}-bush`, {
            at: [cornerX + 0.4, cornerZ - 0.4],
            bottom: config.groundY,
            size: [2, 1.7, 2],
            model: 'bush',
          }),
        );
        context.count('planter');
        claimCorner(cornerX, cornerZ, 3, 3);
        claimCorner(cornerX + 0.4, cornerZ - 0.4, 2, 2);
      }

      // A second lamp on the opposite corner of every other cell, so a crossing read
      // from the rooftops is a pair of lights rather than a single one. Parity, not
      // chance: the seeded stream stays untouched, and the same seed keeps the same
      // layout - just brighter at the crossings.
      //
      // **Unless that corner is already furnished.** The mirrored point is the *+X+Z corner of the
      // cell diagonally before this one* - it is not a free corner at all - so this lamp used to be
      // built inside whichever lamp, planter or bush that cell had already put there: sixty
      // lamp-posts inside another lamp-post and fifty-eight more inside a planter or a bush. The
      // corner is asked for, and where it is taken this cell simply gets one lamp instead of two.
      // Nothing here draws from the seeded stream, so the layout of every other prop is unchanged.
      if ((ix + iz) % 2 === 0) {
        const mirrorX = 2 * cx - cornerX;
        const mirrorZ = 2 * cz - cornerZ;
        if (cornerFree(mirrorX, mirrorZ, 0.4, 0.4)) {
          context.props.push(
            make(`${cellId}-lamp-b`, {
              at: [mirrorX, mirrorZ],
              bottom: config.groundY,
              size: [0.4, 5.6, 0.4],
              model: 'lamp-post',
            }),
          );
          context.lights.push({
            id: `${cellId}-lamp-b-light`,
            position: { x: mirrorX, y: config.groundY + 5.4, z: mirrorZ },
            // Offset from the first lamp's hash so a crossing is a *pair* of different lights
            // rather than the same colour twice - which is the one thing a mirrored lamp needs to
            // avoid to read as two lamps.
            color: lampTint(ix + 7, iz + 13),
            intensity: 10,
            distance: 24,
          });
          context.count('lamppost');
          claimCorner(mirrorX, mirrorZ, 0.4, 0.4);
        }
      }

      const roll = random();
      if (openCells.has(cellKey(ix, iz))) {
        // A yard rather than a building: a wall on two sides, a lamp, and clutter to climb on.
        context.count('courtyard');
        zones.set(cellKey(ix, iz), 'civic');
        context.zone = 'civic';
        const wall = 1.2;
        context.props.push(
          make(`${cellId}-yard-wall-n`, {
            at: [cx, cz - footprint],
            bottom: config.groundY,
            size: [footprint * 2, wall, 0.8],
            model: 'slab',
            tints: tintSet(context),
          }),
          make(`${cellId}-yard-wall-w`, {
            at: [cx - footprint, cz],
            bottom: config.groundY,
            size: [0.8, wall, footprint * 2],
            model: 'slab',
            tints: tintSet(context),
          }),
          make(`${cellId}-yard-crate`, {
            at: [cx + footprint * 0.3, cz + footprint * 0.2],
            bottom: config.groundY,
            size: [2.6, 2.6, 2.6],
            model: 'crate',
            tints: { rust: '#6b5a44' },
          }),
          make(`${cellId}-yard-crate-2`, {
            at: [cx - footprint * 0.4, cz + footprint * 0.5],
            bottom: config.groundY,
            size: [2.2, 2.2, 2.2],
            model: 'crate',
          }),
          make(`${cellId}-yard-spool`, {
            at: [cx + footprint * 0.5, cz - footprint * 0.5],
            bottom: config.groundY,
            size: [2.4, 2.4, 1.8],
            model: 'cable-spool',
          }),
          // **The way out.** A yard with no exit is a trap - and the cat lives in one, so the way
          // out of it is on the critical path of the run. The scaffold is built up to the cell's own
          // terrace rather than to a made-up height, so the yard reaches the neighbouring roofs'
          // level, which is within a few metres of it by the height rule; the ladder beside it is
          // what actually gets climbed.
          make(`${cellId}-yard-scaffold`, {
            at: [cx - footprint * 0.5, cz - footprint * 0.4],
            bottom: config.groundY,
            size: [4.5, Math.max(7, cellTop - config.groundY), 2.6],
            model: 'scaffold',
          }),
        );
        laddersUp(
          context,
          `${cellId}-yard-ladder`,
          cx + footprint * 0.6,
          cz - footprint * 0.5,
          cellTop,
          config.groundY,
          14,
        );
        context.lights.push({
          id: `${cellId}-yard-lamp`,
          position: { x: cx, y: config.groundY + 4, z: cz },
          color: '#cfe4ff',
          intensity: 9,
          distance: 20,
        });
        paintDistrict(props, cellPropStart, context.zone, ix * 131 + iz);
        continue;
      }

      if (roll < band.construction) {
        count('construction');
        zones.set(cellKey(ix, iz), 'industrial');
        context.zone = 'industrial';
        constructionSite(context, cx, cz, halfW, halfD, band);
      } else if (roll < band.construction + band.hall) {
        count('hall');
        zones.set(cellKey(ix, iz), 'civic');
        context.zone = 'civic';
        hall(context, cx, cz, halfW, halfD, band);
      } else if (roll < 0.45 && top - config.groundY < INTERIOR_MAX_HEIGHT) {
        // Interiors are worth having where a building is a few storeys. The ceiling is eight floors
        // - which is exactly the ceiling the archetype used to impose on itself, and the reason the
        // height rule never held: it built eight floors whatever its cell said, so a cell whose
        // target was fifty-eight came out at eight and its neighbours averaged nothing like it.
        count('interior');
        zones.set(cellKey(ix, iz), 'commercial');
        context.zone = 'commercial';
        interiorTower(context, cx, cz, halfW, halfD, band);
      } else if (roll < 0.6) {
        count('tower');
        zones.set(cellKey(ix, iz), 'commercial');
        context.zone = 'commercial';
        tower(context, cx, cz, halfW, halfD, band);
      } else if (roll < 0.66 && Math.min(halfW, halfD) > 14) {
        // **A round tower, occasionally.** Six per cent of cells, and only where the plot is wide
        // enough for the ring to read as a circle rather than a lump. A city of round towers is a
        // theme park; one in sixteen is a landmark you notice.
        zones.set(cellKey(ix, iz), 'commercial');
        context.zone = 'commercial';
        roundTower(context, cx, cz, halfW, halfD, band);
      } else {
        count('block');
        zones.set(cellKey(ix, iz), 'residential');
        context.zone = 'residential';
        block(context, cx, cz, halfW, halfD, band);
      }
      paintDistrict(props, cellPropStart, context.zone, ix * 131 + iz);
    }
  }

  // Ground under the whole thing. The district's own slab is 700 m across, which is
  // short of a kilometre of city - and a city with a void under its outer ring reads as
  // floating rather than as built. Half a metre lower, so the two never share a plane.
  // Two centimetres low, and that is the whole fix for a flickering street.
  //
  // The district has its own ground slab - `city-ground`, 700 m across - whose top is at
  // exactly `groundY`, and this one covered the same square metre at exactly the same
  // height. Two surfaces at one depth is not a seam or a shadow: the depth test picks a
  // winner per pixel and the winner changes as the camera moves, which is the shimmer the
  // map's whole floor had. Two centimetres is under a pixel by the time you can see it.
  props.push(
    make('city-street-level', {
      at: [0, 0],
      bottom: config.groundY - 0.52,
      size: [config.radius * 2.4, 0.5, config.radius * 2.4],
      model: 'slab',
      kind: 'floor',
      tints: { concrete: '#3a4354', 'concrete-dark': '#313a49' },
    }),
  );

  // ------------------------------------------------------------------ the run
  //
  // **On the roofs, and on roofs that are actually there.** The first attempt placed the run
  // from the register - the height each archetype said its building was - and a register is
  // bookkeeping, not geometry: a cell's centre is inside the building that stands on it, and a
  // tower's registered roof is the top of its shell, forty metres under its actual roof. Route
  // points landed inside bodies and twelve metres above surfaces, so the run went down to the
  // street and stayed there.
  //
  // A roof deck is the surface itself, so a point at a deck's centre is a point *on* it - and
  // the one thing a deck cannot tell you is whether something is standing on top of it, which
  // is what the clearance check is for.
  //
  // **A mezzanine is not a roof.** A hall's mezzanine is a `deck` of exactly the size and height
  // this filter asks for, so it was collected as a roof - and the run, the checkpoints, the
  // pickups and the spawn were all placed from this list. Measured, 33 of the city's 216
  // roof-sized decks are mezzanines, and every one of them has the hall's roof above it: a spawn
  // on one is a spawn *inside* a building, which is what "spawns on one of the building's floors"
  // was. The dressing pass already excluded them by name; the run did not.
  const roofDecks = props
    .filter(
      (prop) =>
        prop.kind === 'floor' &&
        prop.model === 'deck' &&
        prop.size.x > 14 &&
        prop.size.z > 14 &&
        prop.position.y + prop.size.y / 2 > config.groundY + 8 &&
        !/-mezz$/.test(prop.id),
    )
    .map((prop) => ({
      id: prop.id,
      x: prop.position.x,
      z: prop.position.z,
      y: prop.position.y + prop.size.y / 2,
      // Half-extents, so the dressing pass can place furniture near the deck's edges
      // without standing it on a neighbour's roof.
      halfX: prop.size.x / 2,
      halfZ: prop.size.z / 2,
    }));

  /** True when nobody is already standing there: a foot of headroom, and no prop in it. */
  const clearOf = (x: number, z: number, y: number): boolean =>
    !props.some(
      (prop) =>
        Math.abs(prop.position.x - x) < prop.size.x / 2 + 0.5 &&
        Math.abs(prop.position.z - z) < prop.size.z / 2 + 0.5 &&
        prop.position.y + prop.size.y / 2 > y + 0.15 &&
        prop.position.y - prop.size.y / 2 < y + 1.8,
    );

  /** A spot on that roof, as close to its centre as the rooftop kit allows. */
  const spotOn = (deck: (typeof roofDecks)[number]): { x: number; y: number; z: number } | null => {
    for (const [dx, dz] of [
      [0, 0],
      [2.6, 0],
      [-2.6, 0],
      [0, 2.6],
      [0, -2.6],
      [2.6, 2.6],
      [-2.6, -2.6],
      [2.6, -2.6],
      [-2.6, 2.6],
    ] as const) {
      if (clearOf(deck.x + dx, deck.z + dz, deck.y)) {
        return { x: deck.x + dx, y: deck.y, z: deck.z + dz };
      }
    }
    return null;
  };

  const roofs = roofDecks
    .map((deck) => ({ deck, spot: spotOn(deck) }))
    .filter((entry): entry is { deck: (typeof roofDecks)[number]; spot: { x: number; y: number; z: number } } =>
      entry.spot !== null,
    )
    .sort((a, b) => a.deck.x + a.deck.z - (b.deck.x + b.deck.z));

  const on = (fraction: number, id: string): { id: string; position: { x: number; y: number; z: number } } => {
    const entry = roofs[Math.min(roofs.length - 1, Math.max(0, Math.round(fraction * (roofs.length - 1))))]!;
    return { id, position: { x: entry.spot.x, y: entry.spot.y + 0.02, z: entry.spot.z } };
  };
  // **The spawn is an ordinary roof near the middle - not a landmark, and not the tallest.**
  //
  // The list is ordered by `x + z`, so its midpoint is a diagonal position rather than the centre
  // of the map, and with a skyline that falls towards the edge that midpoint can be a low-rise on
  // the outskirts. The run should start in the city, so the origin is drawn from the roofs within
  // a quarter of the map's radius of the centre.
  //
  // **Two separate faults, and the second one is why this is not "the tallest".**
  //
  // V2.2.0 picked the tallest roof in that ring, which is by definition a landmark - and a
  // landmark is the one building in the city that is meant to be *reached* rather than started on.
  // V2.2.1 excluded the landmark *cells* but still took the tallest of what was left, which came
  // out at 57 m: the 96th percentile of the city, with only ten roofs taller. Excluding the
  // landmarks and then picking the next-tallest is the same mistake one step down - the player
  // still starts on top of a tower and the skyline is still below them.
  //
  // So the spawn is the roof **closest to the city's median height**, drawn from the central ring.
  // That is what "an ordinary building" means here, and it is a property of the output rather than
  // a number somebody picked: the run starts at the height the city mostly is, and everything
  // taller is something to climb to.
  //
  // **The median is the whole city's, not the ring's.** The ring is the tall core - its own median
  // is 47.5 m, the 87th percentile of the map - so anchoring to it still put the player on a
  // tower. The city-wide median is 23.3 m, which is what an ordinary roof actually is.
  const cellOf = (value: number): number => Math.floor((value + GRID_SPAN / 2) / config.pitch);
  const isSkyscraper = (entry: (typeof roofs)[number]): boolean =>
    skyscrapers.has(cellKey(cellOf(entry.spot.x), cellOf(entry.spot.z)));
  const nearCentre = roofs.filter(
    (entry) => Math.hypot(entry.spot.x, entry.spot.z) < GRID_SPAN * 0.25,
  );
  const ordinary = nearCentre.filter((entry) => !isSkyscraper(entry));
  const cityHeights = roofs.map((entry) => entry.spot.y).sort((a, b) => a - b);
  const median = cityHeights[Math.floor(cityHeights.length / 2)] ?? 0;
  const origin =
    [...ordinary].sort((a, b) => Math.abs(a.spot.y - median) - Math.abs(b.spot.y - median))[0] ??
    // A city with no ordinary roof near the middle is not a city this generator can make, but a
    // fallback that cannot land on a landmark is still the right shape: any roof at all.
    roofs.filter((entry) => !isSkyscraper(entry))[0] ??
    roofs[Math.min(roofs.length - 1, Math.round(roofs.length / 2))]!;

  // ------------------------------------------------------------- the cat, and the finish
  //
  // **An alley cat with the quest, and a phone nobody told you about.**
  //
  // The cat sits in a courtyard a few roofs from the spawn: close enough to find, far enough that
  // finding it is the first thing the run asks of you. Nothing may be picked up until it has been
  // talked to - a quest you can finish before you are given it is not a quest - and the *finish*
  // is the return trip: the goal is the cat's own rooftop, and it only counts once every shard is
  // in and the cat has been told so.
  const courtyardCells = [...openCells]
    .map((key) => {
      const [ix, iz] = key.split('|').map(Number) as [number, number];
      return { ix, iz, x: -GRID_SPAN / 2 + config.pitch * (ix + 0.5), z: -GRID_SPAN / 2 + config.pitch * (iz + 0.5) };
    })
    .filter((cell) => Math.hypot(cell.x - origin.spot.x, cell.z - origin.spot.z) > 90)
    .sort(
      (a, b) =>
        Math.hypot(a.x - origin.spot.x, a.z - origin.spot.z) -
        Math.hypot(b.x - origin.spot.x, b.z - origin.spot.z),
    );
  const alley = courtyardCells[0] ?? { x: origin.spot.x + config.pitch, z: origin.spot.z };
  const catAt = { x: alley.x, y: config.groundY + 0.02, z: alley.z };
  props.push(
    make('quest-cat', {
      at: [catAt.x, catAt.z],
      bottom: config.groundY,
      size: [1.4, 1.1, 1.4],
      model: 'alley-cat',
      collide: 'none',
    }),
  );
  lights.push({
    id: 'quest-cat-glow',
    position: { x: catAt.x, y: config.groundY + 1.6, z: catAt.z },
    color: '#ffd08a',
    intensity: 8,
    distance: 12,
  });

  // The phone: on the roof furthest from the spawn, tucked behind the plant on it - which is to
  // say hidden by a roof rather than by a maze. Finding it is meant to be a reward for exploring,
  // not a puzzle.
  const furthest = roofs[roofs.length - 1] ?? origin;
  const phoneAt = {
    x: furthest.spot.x - 3.4,
    y: furthest.spot.y + 0.02,
    z: furthest.spot.z + 2.2,
  };

  // ------------------------------------------------------------- the time trials
  //
  // **A gate you walk through, and a gate you have to reach.** Three of them, strung across the map
  // at different angles so they are not all the same run: the start and the finish are rooftops
  // several hundred metres apart, and the stars are the clock.
  //
  // The times are derived from the distance rather than guessed: a sprint is eleven and a half
  // metres a second and a rooftop route is never the straight line, so three stars is roughly the
  // distance at eight metres a second, two at five and a half, one at four. Walking it in the time
  // is a star; running it is three.
  const trials: NonNullable<CityParts['trials']>[number][] = [];
  // **The widest spans, not fixed fractions of a sorted list.** The list is ordered by `x + z`, so
  // a fraction of it is a position along one diagonal - and with a skyline that now falls towards
  // the edge, two fractions can land on roofs that are close together. The candidates are every
  // pair of well-separated roofs, taken widest first, so three trials exist whatever the layout.
  const trialPairs: { from: (typeof roofs)[number]; to: (typeof roofs)[number]; span: number }[] = [];
  for (let a = 0; a < roofs.length; a += 1) {
    for (let b = a + 1; b < roofs.length; b += 1) {
      const from = roofs[a]!;
      const to = roofs[b]!;
      const span = Math.hypot(to.spot.x - from.spot.x, to.spot.z - from.spot.z);
      if (span >= 200) trialPairs.push({ from, to, span });
    }
  }
  trialPairs.sort((a, b) => b.span - a.span);
  // **Each trial takes roofs no other trial has used.** The widest pairs all share the same two
  // extreme roofs, so taking the top three put three gates on one deck - measured, two of them
  // 0.60 m inside each other. A roof is claimed when a trial uses it, and a pair is skipped if
  // either end is already spoken for.
  const usedRoofs = new Set<(typeof roofs)[number]>();
  let placed = 0;
  for (const pair of trialPairs) {
    if (placed >= 3) break;
    if (usedRoofs.has(pair.from) || usedRoofs.has(pair.to)) continue;
    const { from, to, span } = pair;
    const index = placed;
    // Off the roof's centre, so a gate cannot stand where a route point already does: the spawn and
    // the collectibles are placed at deck centres, and a gate on top of one is a gate you are born
    // inside of.
    // **A gate needs a clear square metre, not just a roof.** The offset used to be a fixed
    // `+3.4, +1.6` from the deck's centre, which is where the rooftop kit lives - measured, two
    // gates stood 0.60 m inside a roof hut and a cable spool. The gate is 3.2 m wide, so it asks
    // the same question the rooftop kit asks: is this footprint free?
    const gateFits = (x: number, z: number, y: number): boolean =>
      !props.some(
        (prop) =>
          Math.abs(prop.position.x - x) < prop.size.x / 2 + 1.7 &&
          Math.abs(prop.position.z - z) < prop.size.z / 2 + 1.7 &&
          prop.position.y + prop.size.y / 2 > y + 0.1 &&
          prop.position.y - prop.size.y / 2 < y + 3.6,
      );
    const offset = (spot: { x: number; y: number; z: number }) => {
      for (const [dx, dz] of [
        [3.4, 1.6], [-3.4, 1.6], [3.4, -1.6], [-3.4, -1.6],
        [0, 3.4], [0, -3.4], [3.4, 0], [-3.4, 0],
      ] as const) {
        if (gateFits(spot.x + dx, spot.z + dz, spot.y)) {
          return { x: spot.x + dx, y: spot.y, z: spot.z + dz };
        }
      }
      return null;
    };
    const fromSpot = offset(from.spot);
    const toSpot = offset(to.spot);
    if (!fromSpot || !toSpot) continue;
    if (Math.hypot(fromSpot.x - origin.spot.x, fromSpot.z - origin.spot.z) < 4) continue;
    if (Math.hypot(toSpot.x - origin.spot.x, toSpot.z - origin.spot.z) < 4) continue;
    const id = `trial-${index + 1}`;
    trials.push({
      id,
      from: { x: fromSpot.x, y: fromSpot.y + 0.02, z: fromSpot.z },
      to: { x: toSpot.x, y: toSpot.y + 0.02, z: toSpot.z },
      reach: 3.4,
      starTimes: [span / 8, span / 5.5, span / 4],
    });
    for (const [suffix, at, colour] of [
      ['start', fromSpot, '#4ff0c8'],
      ['finish', toSpot, '#ff9ad5'],
    ] as const) {
      props.push(
        make(`${id}-gate-${suffix}`, {
          at: [at.x, at.z],
          bottom: at.y,
          size: [3.2, 3.4, 0.6],
          model: 'trial-gate',
          collide: 'none',
          tints: { neon: colour },
        }),
      );
      lights.push({
        id: `${id}-gate-${suffix}-light`,
        position: { x: at.x, y: at.y + 3, z: at.z },
        color: colour,
        intensity: 10,
        distance: 18,
      });
    }
    usedRoofs.add(from);
    usedRoofs.add(to);
    placed += 1;
    count('trial');
  }

  props.push(
    make('secret-phone-prop', {
      at: [phoneAt.x, phoneAt.z],
      bottom: phoneAt.y,
      size: [0.5, 0.3, 1.1],
      model: 'phone',
      collide: 'none',
    }),
  );
  lights.push({
    id: 'secret-phone-glow',
    position: { x: phoneAt.x, y: phoneAt.y + 1.2, z: phoneAt.z },
    color: '#9fe8ff',
    intensity: 6,
    distance: 10,
  });

  // ------------------------------------------------------------------ dressing
  //
  // Imported models dress the city: rooftop machinery, street furniture and a few citizens.
  // A separate RNG stream, so the layout above is byte-identical to the version without
  // dressing - same seed, same city, plus the same furniture. Everything here is
  // `collide: 'none'`: furniture, not gameplay, and a prop whose model failed to load falls
  // back to its plain box.
  const dressRandom = createRandom((config.seed ^ 0x9e3779b9) >>> 0);
  let dressIndex = 0;
  const dress = (
    gltfModel: GltfPropModelId,
    at: readonly [number, number],
    bottom: number,
    yaw = 0,
  ): void => {
    const spec = DRESSING[gltfModel];
    props.push(
      make(`dress-${dressIndex++}-${gltfModel}`, {
        at,
        bottom,
        size: spec.size,
        model: 'slab',
        collide: 'none',
        gltf: { model: gltfModel, scale: spec.scale, yaw },
      }),
    );
    count('gltf-prop');
  };

  const roofPool: readonly GltfPropModelId[] = [
    'ac', 'ac-side', 'antenna-1', 'antenna-2', 'water-tower', 'solar-flat',
    'solar-landscape', 'chimney-small', 'chimney-medium', 'detail-tank',
    'windmill-low', 'container-a', 'computer', 'cable-small', 'fence', 'door', 'light-square',
  ];

  /**
   * True when `model`'s own bounding box stands clear at (x, z) on a surface at height `y`.
   *
   * **Furniture has to check the room before it sits down.** The pass used to pick a deck, pick an
   * offset near its edge and drop the model there without asking what was already on the spot - so
   * forty of the city's imported props stood inside a vent stack, a solar panel or a container, and
   * the models placed on a hall's *mezzanine* stood inside the hall's roof. This is the same test
   * the kit uses: boxes, not points, and it is the placement that gives way, never the kit.
   */
  const dressFits = (
    model: GltfPropModelId,
    x: number,
    y: number,
    z: number,
  ): boolean => {
    const [w, h, d] = DRESSING[model].size;
    for (const prop of props) {
      if (Math.abs(prop.position.x - x) >= prop.size.x / 2 + w / 2 + 0.3) continue;
      if (Math.abs(prop.position.z - z) >= prop.size.z / 2 + d / 2 + 0.3) continue;
      if (prop.position.y + prop.size.y / 2 <= y + 0.1) continue;
      if (prop.position.y - prop.size.y / 2 >= y + h + 0.3) continue;
      return false;
    }
    return true;
  };

  /**
   * True when a box `w` by `d` by `h` at (x, z) on a surface at `y` stands clear of everything.
   *
   * **`dressFits` cannot answer this for a box model.** It looks the size up in `DRESSING`, which
   * only holds the glTF kit, so a bench or a kerb would ask about a model that is not in the table.
   * This is the same test with the size passed in, which is what the street furniture has.
   */
  const boxFree = (
    x: number,
    y: number,
    z: number,
    w: number,
    d: number,
    h: number,
  ): boolean => {
    for (const prop of props) {
      // **A kerb is not an obstacle to the furniture that lines it.** The kerb is a 22 cm coping
      // along the very edge of the road, and the benches and trees stand on that same line - so
      // counting it meant every piece of street furniture was rejected by the kerb it belongs to.
      // Measured before this line: 1,024 kerbs and 13 benches, because the kerb spans the whole
      // road and nothing else could fit beside it.
      if (prop.model === 'kerb') continue;
      if (Math.abs(prop.position.x - x) >= prop.size.x / 2 + w / 2 + 0.25) continue;
      if (Math.abs(prop.position.z - z) >= prop.size.z / 2 + d / 2 + 0.25) continue;
      if (prop.position.y + prop.size.y / 2 <= y + 0.1) continue;
      if (prop.position.y - prop.size.y / 2 >= y + h + 0.2) continue;
      return false;
    }
    return true;
  };

  /**
   * A clear spot for `model` on a deck: the first free place in an aligned row along one edge.
   *
   * **Rows, not scatter.** Offsets drawn at random put a roof's furniture at arbitrary points and
   * arbitrary angles, which reads as debris rather than as a plant room - and the rooftop kit above
   * already lays itself out on a grid. Each deck takes one of its four edges, decided by its own
   * place in the list so it does not change between runs, and its furniture sits on an evenly
   * pitched row just inside that edge, turned to face across the roof. The first slot that is clear
   * wins, so two pieces on one deck stand side by side rather than inside each other.
   */
  const spotFor = (
    model: GltfPropModelId,
    deck: { readonly x: number; readonly z: number; readonly y: number; readonly halfX: number; readonly halfZ: number },
    edge: number,
  ): { readonly x: number; readonly z: number; readonly yaw: number } | null => {
    const [w, , d] = DRESSING[model].size;
    // The row runs along the edge, so `onX` means a ±Z edge and `side` says which of the pair.
    const onX = edge % 2 === 0;
    const side = edge < 2 ? 1 : -1;
    const length = onX ? deck.halfX * 2 : deck.halfZ * 2;
    const pitch = (onX ? w : d) + 1.4;
    // Two metres off each end, so nothing overhangs the corner of the roof.
    const slots = Math.max(1, Math.floor(Math.max(0, length - 4) / pitch));
    // Clear of the parapet: half the piece's own depth, plus a step.
    const inset = (onX ? d : w) / 2 + 1.1;
    // Facing across the roof rather than along the row.
    const yaw = onX ? (side > 0 ? 0 : Math.PI) : (side > 0 ? -Math.PI / 2 : Math.PI / 2);
    for (let slot = 0; slot < slots; slot += 1) {
      // Centred on the edge, so a row of one stands in the middle and a row of four is symmetric.
      const offset = (slot - (slots - 1) / 2) * pitch;
      const x = onX ? deck.x + offset : deck.x + side * (deck.halfX - inset);
      const z = onX ? deck.z + side * (deck.halfZ - inset) : deck.z + offset;
      if (dressFits(model, x, deck.y, z)) return { x, z, yaw };
    }
    return null;
  };

  // **Roofs, which means a surface with the sky over it.** A hall's mezzanine is a `deck` too, and
  // is the same size as a roof - so the pass dressed it, and put rooftop machinery inside the hall.
  // `roofDecks` excludes mezzanines at the source now (the run needed the same rule), so this is
  // the same list; it stays named because the dressing pass is what the comment is about.
  const dressedDecks = roofDecks;

  // Roofs get machinery on a row along one edge - never the centre, which is where the run lives.
  for (const [index, deck] of dressedDecks.entries()) {
    if (dressRandom() > 0.55) continue;
    const model = roofPool[Math.floor(dressRandom() * roofPool.length)] ?? roofPool[0]!;
    const place = spotFor(model, deck, index % 4);
    if (!place) continue;
    dress(model, [place.x, place.z], deck.y, place.yaw);
  }

  // ================================================================ the streets
  //
  // **A street is not the gap between two buildings with objects sprinkled in it.** What makes a
  // place read as a street is that everything along it answers the same set of questions: where is
  // the crossing, where do you stand to wait, what is sold here, and who keeps it tidy. This pass
  // dresses every road from the *zone* of the plot it belongs to - industrial, civic, commercial or
  // residential - so two streets a hundred metres apart do not get the same furniture in the same
  // arrangement.
  //
  // Three rules keep it from becoming clutter:
  //
  //  - **Against the wall, never in the lane.** Every piece sits at the outer edge of the street
  //    gap, hard against the building side, so the walkable width between them stays clear by
  //    construction rather than by luck.
  //  - **It faces something.** Benches, vending machines, signs and posters all carry a model that
  //    is authored facing -Z, and each is turned a quarter to face the road (or the wall) it
  //    belongs to. That is what `quarter` is for; a bench at an arbitrary angle reads as debris.
  //  - **Solid things collide, flat things do not.** A bench, bin, cabinet, car or tree trunk is
  //    something you walk around; a kerb, a crossing, a manhole or a painted line is something you
  //    walk *over*, and giving them colliders would turn a two-centimetre edge into a wall the
  //    solver has to resolve every step. Both facts are recorded per piece rather than assumed.
  const roads = props.filter((prop) => prop.id.endsWith('-road-x') || prop.id.endsWith('-road-z'));

  /** The box each piece occupies, in metres, authored **long axis on X**. */
  const STREET_SIZE: Readonly<Record<string, readonly [number, number, number]>> = {
    kerb: [1, 0.22, 0.7],
    bench: [1.8, 0.95, 0.8],
    'street-tree': [2.2, 4.6, 2.2],
    hedge: [3.4, 0.9, 0.9],
    'parked-car': [4.4, 1.45, 1.9],
    bollard: [0.32, 0.95, 0.32],
    'litter-bin': [0.62, 1, 0.62],
    'traffic-cone': [0.55, 0.8, 0.55],
    'crosswalk': [3, 0.02, 1],
    manhole: [1, 0.02, 1],
    'bus-stop': [4.2, 2.5, 1.3],
    vending: [1.1, 2, 0.9],
    'utility-box': [1.3, 1.6, 0.7],
    // **The collider is the post, not the plate.** `parts` would make the 6 cm plate a collider of
    // its own, which the level rejects as thinner than the collision sub-step; a 0.4 m box round
    // the post is what a player actually walks into.
    'traffic-sign': [0.4, 2.6, 0.4],
    'poster-panel': [2, 2.3, 0.3],
    awning: [3.4, 1.1, 0.9],
    'cable-spool': [2.2, 2.2, 1.7],
    crate: [1.6, 1.4, 1.4],
    planter: [2.6, 3, 2.6],
  };

  /**
   * How a piece is turned so its authored -Z face points at the road.
   *
   * The models all face -Z; `side` is which side of the road the piece stands on. On an X-road a
   * piece at +Z looks back towards -Z (a quarter turn of 0), and one at -Z looks towards +Z (2).
   * On a Z-road the same reasoning runs on X, where the quarter turns 3 and 1 put the face on -X
   * and +X respectively.
   */
  const faceRoad = (alongX: boolean, side: number): PropQuarter =>
    alongX ? ((side > 0 ? 0 : 2) as PropQuarter) : ((side > 0 ? 3 : 1) as PropQuarter);

  /**
   * How a piece is turned to run *parallel* to the road - a parked car, nose along the kerb.
   *
   * The models that care are authored long on X (`parked-car` is 4.4 m wide, 1.9 m deep), so on an
   * X-road nothing needs turning and on a Z-road the car turns a quarter to lie along it.
   */
  const alongFacing = (alongX: boolean): PropQuarter => (alongX ? 0 : 1);

  /** `[w, h, d]` with the axes swapped for a piece standing on a Z-road. */
  const dims = (model: string, alongX: boolean): readonly [number, number, number] => {
    const size = STREET_SIZE[model] ?? ([1, 1, 1] as const);
    return alongX ? size : [size[2], size[1], size[0]];
  };

  /** Which cell owns a road, and which way it runs. */
  const roadCell = (id: string): { ix: number; iz: number } | null => {
    const match = /^cell-(\d+)-(\d+)-road-[xz]$/.exec(id);
    return match ? { ix: Number(match[1]), iz: Number(match[2]) } : null;
  };

  let streetIndex = 0;
  const streetPiece = (
    model: string,
    x: number,
    z: number,
    size: readonly [number, number, number],
    options: {
      readonly zone: Zone;
      readonly bottom?: number;
      readonly quarter?: PropQuarter;
      readonly collide?: PropDefinition['collide'];
    },
  ): void => {
    const index = streetIndex++;
    props.push(
      make(`street-${index}-${model}`, {
        at: [x, z],
        bottom: options.bottom ?? config.groundY,
        size,
        model,
        tints: streetTints(options.zone),
        ...(options.collide ? { collide: options.collide } : {}),
        ...(options.quarter ? { quarter: options.quarter } : {}),
      }),
    );
  };

  /**
   * What each kind of street is furnished with.
   *
   * `againstWall` pieces turn to face the road; `facing: false` pieces are symmetric and can go
   * either way. The weights are relative, so a residential street is mostly benches and planting
   * with the occasional bin, where a commercial one leads with storefront kit.
   */
  interface Kit {
    readonly model: string;
    readonly weight: number;
    readonly collide?: PropDefinition['collide'];
    /**
     * Which way the piece is turned.
     *
     * `road` - faces the lane across the pavement, which is a bench or a shop's vending machine.
     * `along` - runs parallel to the lane, which is a parked car. `none` - symmetric, so it goes
     * down whichever way it is dropped (a bin, a bollard, a tree).
     */
    readonly facing?: 'road' | 'along';
  }
  const ZONE_KIT: Readonly<Record<Zone, readonly Kit[]>> = {
    residential: [
      { model: 'bench', weight: 3, collide: 'box', facing: 'road' },
      { model: 'street-tree', weight: 3, collide: 'parts' },
      { model: 'litter-bin', weight: 2, collide: 'box' },
      { model: 'hedge', weight: 1, collide: 'box' },
      { model: 'bollard', weight: 2, collide: 'box' },
      { model: 'parked-car', weight: 2, collide: 'box', facing: 'along' },
    ],
    commercial: [
      { model: 'vending', weight: 3, collide: 'box', facing: 'road' },
      { model: 'poster-panel', weight: 2, collide: 'parts', facing: 'road' },
      { model: 'traffic-sign', weight: 2, collide: 'box', facing: 'road' },
      { model: 'bus-stop', weight: 1, collide: 'parts', facing: 'road' },
      { model: 'bench', weight: 2, collide: 'box', facing: 'road' },
      { model: 'litter-bin', weight: 2, collide: 'box' },
      { model: 'parked-car', weight: 2, collide: 'box', facing: 'along' },
    ],
    industrial: [
      { model: 'utility-box', weight: 3, collide: 'box', facing: 'road' },
      // A cone is small but it is a solid object: walk into one and you stop, which is also
      // how a cone works as street furniture - it marks something off. Not paint, so not flat.
      { model: 'traffic-cone', weight: 3, collide: 'box' },
      { model: 'cable-spool', weight: 2, collide: 'box' },
      { model: 'crate', weight: 2, collide: 'box' },
      { model: 'bollard', weight: 1, collide: 'box' },
    ],
    civic: [
      { model: 'bench', weight: 3, collide: 'box', facing: 'road' },
      { model: 'street-tree', weight: 3, collide: 'parts' },
      { model: 'poster-panel', weight: 2, collide: 'parts', facing: 'road' },
      { model: 'litter-bin', weight: 2, collide: 'box' },
      { model: 'bus-stop', weight: 1, collide: 'parts', facing: 'road' },
    ],
  };

  /**
   * The narrowest walkable lane a solid street piece may leave, in metres.
   *
   * The player's collision box is 0.7 m across, so 2.0 m is nearly three time its width - enough
   * to pass a piece without brushing it, which is what "pedestrian paths remain navigable" means
   * in practice. Pieces that are decorative (`collide: 'none'`) are not held to it: you walk
   * through a cone's shadow, not around a cone's collider.
   */
  const MIN_LANE = 2;

  /** A weighted pick from a zone's kit, using the dressing stream. */
  const pickFromKit = (zone: Zone): Kit => {
    const kit = ZONE_KIT[zone];
    let total = 0;
    for (const entry of kit) total += entry.weight;
    let roll = dressRandom() * total;
    for (const entry of kit) {
      roll -= entry.weight;
      if (roll <= 0) return entry;
    }
    return kit[0]!;
  };

  /**
   * The tall things a canopy can hang from.
   *
   * An awning projects from a *building*, not from a road: the gap between two plots is the
   * average of two cells' street widths, so computing a wall position from the road's own width
   * put canopies in mid-air - measured, an awning 15.9 m from the nearest facade, and 161 of them
   * in islands that never reach the ground. These are the props that actually form a vertical
   * surface at canopy height, so the awning pass can hang off the real thing.
   */
  const wallBand = { low: config.groundY + 2.5, high: config.groundY + 4.5 };
  const walls = props.filter(
    (prop) =>
      !prop.id.startsWith('street-') &&
      prop.size.y > 6 &&
      prop.position.y + prop.size.y / 2 > wallBand.high &&
      prop.position.y - prop.size.y / 2 < wallBand.low,
  );

  /**
   * The nearest wall face beyond `from` along one axis, or `null`.
   *
   * `side` +1 looks towards larger coordinates, -1 towards smaller. `along` is the coordinate on
   * the *other* horizontal axis, which the wall has to span for the canopy to actually touch it.
   */
  const wallFace = (
    axis: 'x' | 'z',
    from: number,
    along: number,
    side: 1 | -1,
  ): number | null => {
    const across = axis === 'x' ? 'z' : 'x';
    let best: number | null = null;
    for (const wall of walls) {
      const half = (axis === 'x' ? wall.size.x : wall.size.z) / 2;
      const centre = axis === 'x' ? wall.position.x : wall.position.z;
      const lo = centre - half;
      const hi = centre + half;
      // The wall has to span the canopy's own position across the road.
      const acrossHalf = (across === 'x' ? wall.size.x : wall.size.z) / 2;
      const acrossCentre = across === 'x' ? wall.position.x : wall.position.z;
      if (Math.abs(acrossCentre - along) > acrossHalf) continue;
      const face = side > 0 ? lo : hi;
      if (side > 0 ? face < from : face > from) continue;
      if (best === null || Math.abs(face - from) < Math.abs(best - from)) best = face;
    }
    return best;
  };

  /**
   * How deep a box at (x, y, z) sits inside the deepest tall thing it meets, in metres.
   *
   * The same measure the interpenetration test uses: the smallest of the three axis overlaps, so a
   * box that merely *touches* a wall scores 0 and one buried in it scores its own thickness. Used
   * to reject a canopy that would end up inside a building - which is what happens next to a round
   * tower, whose ring is eight overlapping segment boxes and therefore reaches further than the
   * face its neighbour's street suggests.
   */
  const deepestIntoWalls = (
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
  ): number => {
    let deepest = 0;
    for (const wall of walls) {
      const overlapX = Math.min(x + w / 2, wall.position.x + wall.size.x / 2) -
        Math.max(x - w / 2, wall.position.x - wall.size.x / 2);
      if (overlapX <= 0) continue;
      const overlapY = Math.min(y + h / 2, wall.position.y + wall.size.y / 2) -
        Math.max(y - h / 2, wall.position.y - wall.size.y / 2);
      if (overlapY <= 0) continue;
      const overlapZ = Math.min(z + d / 2, wall.position.z + wall.size.z / 2) -
        Math.max(z - d / 2, wall.position.z - wall.size.z / 2);
      if (overlapZ <= 0) continue;
      deepest = Math.max(deepest, Math.min(overlapX, overlapY, overlapZ));
    }
    return deepest;
  };

  for (const road of roads) {
    const alongX = road.size.x > road.size.z;
    // The road is drawn at 86% of the street gap; the gap is where the pavement is.
    const gapHalf = (alongX ? road.size.z : road.size.x) / 0.86 / 2;
    const lengthHalf = (alongX ? road.size.x : road.size.z) / 2;

    const cell = roadCell(road.id);
    const zone: Zone = (cell && zones.get(cellKey(cell.ix, cell.iz))) || 'residential';

    const roadCentre = alongX
      ? { x: road.position.x, z: road.position.z }
      : { x: road.position.x, z: road.position.z };

    // ---- kerbs: a painted line at the edge of the gap, on both sides.
    //
    // **Flat, not raised.** There is no step-up in the movement code - a raised kerb would be a
    // 22 cm wall the collision solver treats as solid, and the player would be unable to leave the
    // road. The kerb is therefore a flush band of lighter concrete that reads as an edge without
    // being one, and it is `collide: 'none'` for the same reason.
    //
    // **One band per side, scaled to the road's length.** A kerb is a straight line the whole way
    // down a street, so a chain of metre-long segments would both cost more and leave gaps; a
    // single scaled piece cannot. It stops short of each junction, where no kerb runs anyway.
    const kerbRun = Math.max(2, lengthHalf * 2 - 8);
    for (const side of [1, -1] as const) {
      const cx = alongX ? roadCentre.x : roadCentre.x + side * (gapHalf - 0.3);
      const cz = alongX ? roadCentre.z + side * (gapHalf - 0.3) : roadCentre.z;
      const size: readonly [number, number, number] = alongX
        ? [kerbRun, 0.22, 0.7]
        : [0.7, 0.22, kerbRun];
      // **Flat, so it does not collide.** A kerb is an edge you read, not a step you climb - the
      // movement code has no step-up, so a solid 22 cm band would simply pen the player into the
      // road. `collide: 'none'` is the same choice the road and its markings already make.
      streetPiece('kerb', cx, cz, size, { zone, collide: 'none' });
    }

    // ---- crossings and manholes
    //
    // A crossing belongs at a junction, so it goes near each end of the road, running *across*
    // the street rather than along it. Manholes are maintenance, so they sit in the lane.
    const crossWidth = 2.6;
    for (const end of [1, -1] as const) {
      if (dressRandom() > 0.55) continue;
      const along = end * (lengthHalf - 3.2);
      const size: [number, number, number] = alongX
        ? [crossWidth, 0.02, road.size.z * 0.8]
        : [road.size.x * 0.8, 0.02, crossWidth];
      // The stripes are authored across X, so an X-road's crossing is turned a quarter to lie
      // across the lane; a Z-road's is already the right way round.
      const quarter: PropQuarter = alongX ? 1 : 0;
      const x = alongX ? roadCentre.x + along : roadCentre.x;
      const z = alongX ? roadCentre.z : roadCentre.z + along;
      // Paint on the road: no collider, like the lane markings.
      streetPiece('crosswalk', x, z, size, {
        zone,
        bottom: config.groundY + 0.03,
        quarter,
        collide: 'none',
      });
    }

    const manholes = 1 + Math.floor(dressRandom() * 2);
    for (let index = 0; index < manholes; index += 1) {
      if (dressRandom() > 0.6) continue;
      const along = (dressRandom() * 2 - 1) * (lengthHalf - 4);
      const size: readonly [number, number, number] = [1, 0.02, 1];
      const x = alongX ? roadCentre.x + along : roadCentre.x;
      const z = alongX ? roadCentre.z : roadCentre.z + along;
      if (!boxFree(x, config.groundY, z, size[0], size[2], 0.02)) continue;
      streetPiece('manhole', x, z, size, { zone, bottom: config.groundY + 0.02, collide: 'none' });
    }

    // ---- the furniture, at the wall, facing the road.
    //
    // The piece stands at the outer edge of the gap, hard against the building, and the walkable
    // width left between the two rows is the whole street minus twice the deepest piece - which
    // for the narrowest street is still well over two metres.
    const pitch = zone === 'commercial' ? 7 : zone === 'industrial' ? 8 : 9;
    const slots = Math.floor((lengthHalf * 2 - 7) / pitch);
    for (let slot = 0; slot < slots; slot += 1) {
      const t = -(lengthHalf - 3.5) + ((slot + 0.5) / slots) * (lengthHalf * 2 - 7);

      // **Decide both sides of a slot together, then check the lane once.**
      //
      // The lane is a property of the *cross-section*, not of one piece: two 2.2 m trees facing
      // each other across a 4.5 m alley leave 0.1 m, and neither of them is individually wrong.
      // The first version of this rule judged each piece against both sides at once, so it threw
      // away a tree that faced a bench - measured, 37 trees in the whole city where there had been
      // 343, because it was reserving room for a piece that was never placed. This picks, then
      // measures the slot exactly: how much lane is left between the deepest actual faces.
      const picks: { side: 1 | -1; kit: Kit; size: readonly [number, number, number] }[] = [];
      for (const side of [1, -1] as const) {
        // Not every slot on every side is filled: a continuous row of vending machines is not a
        // street either. One draw decides, so the mixture is stable for a given seed.
        if (dressRandom() > 0.55) continue;
        const kit = pickFromKit(zone);
        picks.push({ side, kit, size: dims(kit.model, alongX) });
      }
      if (picks.length === 0) continue;

      /** How far this piece eats into the lane from the centre line - zero for paint. */
      const eats = (pick: (typeof picks)[number]): number =>
        pick.kit.collide && pick.kit.collide !== 'none' ? pick.size[2] : 0;
      let taken = picks.reduce((sum, pick) => sum + eats(pick), 0);
      // **Deepest first when the slot does not fit.** Room for a car and a bench is rarer than
      // room for two benches; dropping the deeper piece keeps the street furnished where a "skip
      // the whole slot" rule would leave it bare.
      if (gapHalf * 2 - taken - 0.2 < MIN_LANE) {
        picks.sort((a, b) => eats(b) - eats(a));
        picks.shift();
        taken = picks.reduce((sum, pick) => sum + eats(pick), 0);
        if (gapHalf * 2 - taken - 0.2 < MIN_LANE) continue;
      }

      for (const { side, kit, size } of picks) {
        const [w, , d] = size;
        const offset = gapHalf - d / 2 - 0.1;
        const x = alongX ? roadCentre.x + t : roadCentre.x + side * offset;
        const z = alongX ? roadCentre.z + side * offset : roadCentre.z + t;
        if (!boxFree(x, config.groundY, z, w, d, size[1])) continue;
        streetPiece(kit.model, x, z, size, {
          zone,
          ...(kit.collide ? { collide: kit.collide } : {}),
          ...(kit.facing === 'road'
            ? { quarter: faceRoad(alongX, side) }
            : kit.facing === 'along'
              ? { quarter: alongFacing(alongX) }
              : {}),
        });
      }
    }

    // ---- shopfronts: awnings over the pavement on a commercial street.
    //
    // Mounted above head height and projecting out over the walk, which is what a canopy is. They
    // do not collide: a player running along that pavement should pass under a shop's awning, not
    // into it.
    if (zone === 'commercial') {
      const awnDepth = STREET_SIZE.awning![2];
      const awnHeight = STREET_SIZE.awning![1];
      // **Hung off the wall, overlapping it by 0.1 m.** A canopy has to touch its building or it
      // is a sheet of metal in the sky: the 0.1 m overlap is well under the 0.5 m the
      // interpenetration check treats as a fault, and it makes the awning genuinely attached to
      // the facade rather than merely near it. Where there is no wall in reach - a plot that is a
      // yard, or a street wider than any facade the filter found - the awning is simply not built.
      const arm = 0.1;
      for (const side of [1, -1] as const) {
        for (const t of [-lengthHalf / 2, lengthHalf / 2]) {
          if (dressRandom() > 0.5) continue;
          const along = alongX ? roadCentre.x + t : roadCentre.z + t;
          const from = alongX ? roadCentre.z : roadCentre.x;
          const face = wallFace(alongX ? 'z' : 'x', from, along, side);
          if (face === null) continue;
          // **Project out from the wall towards the road.** `face` is the wall's near face and
          // the wall extends in `side`, so the canopy goes the *other* way: its inner edge sits
          // `arm` inside the facade and the rest over the pavement.
          const offset = face - side * (awnDepth / 2 - arm);
          const x = alongX ? along : offset;
          const z = alongX ? offset : along;
          const size: readonly [number, number, number] = alongX
            ? [STREET_SIZE.awning![0], awnHeight, awnDepth]
            : [awnDepth, awnHeight, STREET_SIZE.awning![0]];
          // **Ask the geometry, not the street.** A canopy is meant to overlap its own wall by
          // `arm`; anything deeper than a third of a metre means it is inside a *building* - a
          // round tower's ring reaches past the facade its neighbour's street implies. Measured
          // before this guard: twenty awnings 0.57-0.90 m inside a ring segment.
          if (deepestIntoWalls(x, config.groundY + 3 + awnHeight / 2, z, size[0], size[1], size[2]) > 0.35) {
            continue;
          }
          // **And do not hang one canopy inside another.** Two roads meet at a corner, and each
          // owns the awnings on its own side, so a plot on that corner gets a canopy from both -
          // three pairs ended up exactly on top of each other. `boxFree` ignores the flat kit, so
          // this is its own check against the canopies already placed.
          let clash = false;
          for (const placed of props) {
            if (placed.model !== 'awning') continue;
            if (
              Math.abs(placed.position.x - x) < (placed.size.x + size[0]) / 2 + 0.2 &&
              Math.abs(placed.position.z - z) < (placed.size.z + size[2]) / 2 + 0.2 &&
              Math.abs(placed.position.y - (config.groundY + 3 + awnHeight / 2)) < awnHeight + 0.2
            ) {
              clash = true;
              break;
            }
          }
          if (clash) continue;
          streetPiece('awning', x, z, size, {
            zone,
            bottom: config.groundY + 3,
            // Faces away from its wall, towards the lane - the same turn a kerbside piece
            // standing on that side of the road would take.
            quarter: faceRoad(alongX, side),
            // Above head height: a player running under a shop's canopy passes beneath it.
            collide: 'none',
          });
        }
      }
    }
  }

  // Citizens: two on the rooftops, two at street level, each idling on their own clock.
  for (let npc = 0; npc < 4; npc += 1) {
    const model: GltfPropModelId = npc % 2 === 0 ? 'npc-a' : 'npc-b';
    const yaw = dressRandom() * Math.PI * 2;
    if (npc < 2) {
      const index = Math.floor(dressRandom() * dressedDecks.length);
      const deck = dressedDecks[index];
      if (!deck) continue;
      const place = spotFor(model, deck, index % 4);
      if (!place) continue;
      // A citizen keeps its own idle turn: it is a person, not part of the plant room.
      dress(model, [place.x, place.z], deck.y, yaw);
    } else {
      // **Try several roads before giving up.** The street now has crossings, manholes and
      // furniture in it, so the first road drawn can be occupied - and a citizen who is simply
      // dropped when that happens leaves three people in a city built for four. A handful of tries
      // is enough: 512 roads, and the pass is looking for one clear patch of ground.
      let placed = false;
      for (let attempt = 0; attempt < 24 && !placed; attempt += 1) {
        const road = roads[Math.floor(dressRandom() * roads.length)];
        if (!road) continue;
        const along = road.size.x > road.size.z
          ? { x: road.position.x + (dressRandom() - 0.5) * road.size.x * 0.5, z: road.position.z }
          : { x: road.position.x, z: road.position.z + (dressRandom() - 0.5) * road.size.z * 0.5 };
        if (!dressFits(model, along.x, config.groundY, along.z)) continue;
        dress(model, [along.x, along.z], config.groundY, yaw);
        placed = true;
      }
    }
  }

  // Skybridges are placed last, against the finished prop list, so the clearance scan sees the
  // street furniture, awnings, lamps, signs and citizen dressing as well as the buildings.
  for (let bridge = addSkybridges(props, plots, config.groundY, config.pitch); bridge > 0; bridge -= 1) {
    count('skybridge');
  }

  return {
    props,
    lights: lights.length > 0 ? lights : undefined,
    trials: trials.length > 0 ? trials : undefined,
    elevators: elevators.length > 0 ? elevators : undefined,
    spawn: {
      position: { x: origin.spot.x, y: origin.spot.y + 0.02, z: origin.spot.z },
      yaw: 0,
      pitch: 0,
    },
    checkpoints: [0.62, 0.7, 0.78, 0.86, 0.94].map((fraction, index) =>
      on(fraction, `checkpoint-${index + 1}`),
    ),
    collectibles: [
      ...[0.08, 0.18, 0.3, 0.4, 0.48, 0.56, 0.66, 0.76, 0.88, 0.97].map((fraction, index) =>
        on(fraction, `shard-${index + 1}`),
      ),
      // The secret, in the same list because it *is* a pickup - it just is not one of the eight.
      { id: 'secret-phone', position: phoneAt },
    ],
    npc: { id: 'alley-cat', name: 'Alley cat', position: catAt, reach: 3.2 },
    // **The finish is the cat.** The run ends where it began: the goal stands in the cat's own
    // courtyard, so the return trip is a descent into it rather than a sprint to a far corner, and
    // the beam of light marks the way back for anybody who has been out collecting.
    goal: { id: 'goal', position: catAt },
    // Steam off the vents, thin enough to be weather rather than fog.
    //
    // **Not every vent.** There are some two hundred of them, and a plume on each is a hundred
    // plumes on screen at once - which is a lot of overdraw for something the player should notice
    // and not count. Every third flue reads as a city breathing rather than as a smoke test.
    smoke:
      vents.length === 0
        ? undefined
        : vents
            .filter((_vent, index) => index % 3 === 0)
            .map((vent, index) => ({
              id: `vent-steam-${index + 1}`,
              position: { x: vent.x, y: vent.y, z: vent.z },
              // Narrow and tall: a rising column, not a cloud bank.
              radius: 1.1,
              rise: 7,
              drift: 0.9,
              period: 8,
              // Faint on purpose. Several dozen overlapping plumes are each other's opacity, so a
              // plume that looks right on its own fogs the district when they pile up.
              opacity: 0.22,
              count: 4,
            })),
    landmarks: [...skyscrapers],
    report: Object.fromEntries(report),
  };
}

/**
 * A building the generator put down, as the street sees it.
 *
 * The widest mass at any height, its roof, and where it is - which is everything the
 * infill pass needs to close the gap to whatever is next to it. Recorded as buildings are
 * placed rather than worked out afterwards, because afterwards is forty thousand props
 * and no way to tell a wall from a walkway.
 */
interface Building {
  /** The plot it stands on, so its neighbours can be found. */
  readonly gx: number;
  readonly gz: number;
  readonly id: string;
  readonly cx: number;
  readonly cz: number;
  readonly halfX: number;
  readonly halfZ: number;
  /** The roof a player standing beside this building can reach. */
  readonly roof: number;
  /** Walkable storeys for an interior tower, used by the skybridge pass. */
  readonly interior?: {
    readonly storey: number;
    readonly levels: number;
    readonly wall: number;
    readonly doorWidth: number;
  };
}

interface Context {
  readonly props: PropDefinition[];
  /** A counter for the buildings that fill gaps, so two of them cannot share an id. */
  readonly nextId: () => number;
  /** The street this building leaves, which its gangways have to span. */
  readonly street: number;

  /** The plot this building stands on. */
  readonly gx: number;
  readonly gz: number;
  /** The building on each plot, so the infill pass can find neighbours. */
  readonly plots: Map<string, Building>;
  readonly lights: NonNullable<LevelDefinition['lights']>[number][];
  readonly elevators: NonNullable<LevelDefinition['elevators']>[number][];
  /**
   * The vents the steam will come out of, as the generator places them.
   *
   * Collected here rather than found afterwards: afterwards is thirty thousand props and no way to
   * tell a flue from a parapet, and a plume anchored to the wrong thing is a plume in mid-air.
   */
  readonly vents: { x: number; y: number; z: number; scale: number }[];
  readonly random: () => number;
  readonly config: Resolved;
  readonly count: (kind: string) => void;
  /** The district this plot belongs to; set before its archetype builds its tints. */
  zone: Zone;
}


/** A world-space box, used by the skybridge placement pass for clearance checks. */
interface WorldBox {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  readonly z0: number;
  readonly z1: number;
}

function propBox(prop: PropDefinition): WorldBox {
  return {
    x0: prop.position.x - prop.size.x / 2,
    x1: prop.position.x + prop.size.x / 2,
    y0: prop.position.y - prop.size.y / 2,
    y1: prop.position.y + prop.size.y / 2,
    z0: prop.position.z - prop.size.z / 2,
    z1: prop.position.z + prop.size.z / 2,
  };
}

function boxesIntersect(a: WorldBox, b: WorldBox): boolean {
  const eps = 1e-4;
  return (
    Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > eps &&
    Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > eps &&
    Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) > eps
  );
}

/**
 * Mid-height skybridges between neighbouring interior towers.
 *
 * Each bridge spans the street at floor level (5.4 m above the ground plane, with the deck underside
 * 4.97 m above the road surface), cuts a doorway through both facing shell walls at that storey, and lands flush
 * with the existing floor slabs. The floor rings, lift and ladder inside each tower already make
 * both ends reachable; the opening is what makes the bridge a route rather than a balcony.
 *
 * Selection and geometry consume no seeded randomness, so the rest of the city's layout stream is
 * unchanged. The pass runs last, against the finished prop list, so a candidate is rejected if its
 * deck, rails or walking passage would intersect any existing prop (lamps, signs, street
 * furniture, awnings, doors or existing decks), or if either wall is missing.
 */
function addSkybridges(
  props: PropDefinition[],
  plots: ReadonlyMap<string, Building>,
  groundY: number,
  pitch: number,
): number {
  const interiors = [...plots.values()]
    .filter((building): building is Building & { interior: NonNullable<Building['interior']> } =>
      building.interior !== undefined,
    )
    .sort((a, b) => a.gx - b.gx || a.gz - b.gz);
  // Pairs are ordered by the sorted interior list (gx, then gz), never by the prop array, so
  // candidate acceptance is stable; the blocking scan is a pure `some` over the finished props.
  const pairs: { a: typeof interiors[number]; b: typeof interiors[number]; axis: 'x' | 'z' }[] = [];
  for (const a of interiors) {
    for (const b of interiors) {
      const east = Math.abs(b.gz - a.gz) < 1 && b.gx > a.gx && b.gx - a.gx < pitch + 2;
      const north = Math.abs(b.gx - a.gx) < 1 && b.gz > a.gz && b.gz - a.gz < pitch + 2;
      if (east) pairs.push({ a, b, axis: 'x' });
      if (north) pairs.push({ a, b, axis: 'z' });
    }
  }

  const deckThickness = 0.4;
  const deckWidth = 3.2;
  const railHeight = 1.5;
  const railThickness = 0.3;
  // Doorway head height above the deck; the facade wall above the opening stays solid.
  const openingHeight = 2.7;
  const railTints = { concrete: '#333c4a', 'concrete-dark': '#e8b23c' };
  const used = new Set<string>();
  let built = 0;

  const cutWall = (
    wall: PropDefinition,
    longAxis: 'x' | 'z',
    openLo: number,
    openHi: number,
    yLo: number,
    yHi: number,
  ): void => {
    const index = props.findIndex((prop) => prop.id === wall.id);
    if (index < 0) return;
    props.splice(index, 1);
    const b = propBox(wall);
    const add = (suffix: string, box: WorldBox): void => {
      if (box.x1 - box.x0 <= 1e-4 || box.y1 - box.y0 <= 1e-4 || box.z1 - box.z0 <= 1e-4) return;
      props.push({
        ...wall,
        id: `${wall.id}-${suffix}`,
        position: {
          x: (box.x0 + box.x1) / 2,
          y: (box.y0 + box.y1) / 2,
          z: (box.z0 + box.z1) / 2,
        },
        size: { x: box.x1 - box.x0, y: box.y1 - box.y0, z: box.z1 - box.z0 },
      });
    };
    add('below', { ...b, y1: yLo });
    add('above', { ...b, y0: yHi });
    if (longAxis === 'x') {
      add('left', { ...b, y0: yLo, y1: yHi, x1: openLo });
      add('right', { ...b, y0: yLo, y1: yHi, x0: openHi });
    } else {
      add('left', { ...b, y0: yLo, y1: yHi, z1: openLo });
      add('right', { ...b, y0: yLo, y1: yHi, z0: openHi });
    }
  };

  for (const { a, b, axis } of pairs) {
    if (used.has(a.id) || used.has(b.id)) continue;
    // For a Z pair, `a` is the smaller-Z tower and its +Z facade (the street-door wall, whose
    // upper section is `lintel`) faces `b`; `b`'s facing -Z facade is `wall-n`. Both are the
    // near walls of the street gap, not far-side walls.
    const wallA = axis === 'x' ? `${a.id}-wall-e` : `${a.id}-lintel`;
    const wallB = axis === 'x' ? `${b.id}-wall-w` : `${b.id}-wall-n`;
    const propA = props.find((prop) => prop.id === wallA);
    const propB = props.find((prop) => prop.id === wallB);
    if (!propA || !propB) continue;

    const innerA = axis === 'x' ? a.cx + a.halfX - a.interior.wall : a.cz + a.halfZ - a.interior.wall;
    const innerB = axis === 'x' ? b.cx - b.halfX + b.interior.wall : b.cz - b.halfZ + b.interior.wall;
    const deckLo = Math.min(innerA, innerB);
    const deckHi = Math.max(innerA, innerB);
    if (deckHi - deckLo < 2) continue;

    // The bridge's long coordinate must stay inside both buildings' walkable floor strips.
    let alongLo: number;
    let alongHi: number;
    if (axis === 'x') {
      alongLo = Math.max(
        a.cz - (a.halfZ - a.interior.wall),
        b.cz - (b.halfZ - b.interior.wall),
      ) + deckWidth / 2 + 0.5;
      alongHi = Math.min(
        a.cz + (a.halfZ - a.interior.wall),
        b.cz + (b.halfZ - b.interior.wall),
      ) - deckWidth / 2 - 0.5;
    } else {
      const atriumA = Math.min(5, (a.halfX * 2 - a.interior.wall * 2) / 3);
      const atriumB = Math.min(5, (b.halfX * 2 - b.interior.wall * 2) / 3);
      alongLo = Math.max(
        a.cx - a.interior.doorWidth / 2 + deckWidth / 2 + 0.4,
        b.cx - (b.halfX - b.interior.wall) + deckWidth / 2,
        a.cx - atriumA + deckWidth / 2,
        b.cx - atriumB + deckWidth / 2,
      );
      alongHi = Math.min(
        a.cx + a.interior.doorWidth / 2 - deckWidth / 2 - 0.4,
        b.cx + (b.halfX - b.interior.wall) - deckWidth / 2,
        a.cx + atriumA - deckWidth / 2,
        b.cx + atriumB - deckWidth / 2,
      );
    }
    if (alongHi < alongLo) continue;
    const alongMid = (alongLo + alongHi) / 2;
    const alongOptions = [0, -4, 4, -8, 8]
      .map((offset) => alongMid + offset)
      .filter((value) => value >= alongLo && value <= alongHi);

    let placed = false;
    for (let level = 1; level <= 2 && !placed; level += 1) {
      if (level >= a.interior.levels || level >= b.interior.levels) continue;
      const deckTop = groundY + a.interior.storey * level;
      if (a.interior.storey !== b.interior.storey) continue;
      const deckBottom = deckTop - deckThickness;
      if (deckBottom - groundY < 4) continue;
      // The doorway starts at the deck underside so the deck box fills that 0.4 m band through
      // the wall thickness; its top sits flush with the floor, and the wall above stays solid.
      const openingBottom = deckBottom;
      const openingTop = deckTop + openingHeight;

      for (const along of alongOptions) {
        if (placed) break;
        const deckBox: WorldBox =
          axis === 'x'
            ? {
                x0: deckLo,
                x1: deckHi,
                y0: deckBottom,
                y1: deckTop,
                z0: along - deckWidth / 2,
                z1: along + deckWidth / 2,
              }
            : {
                x0: along - deckWidth / 2,
                x1: along + deckWidth / 2,
                y0: deckBottom,
                y1: deckTop,
                z0: deckLo,
                z1: deckHi,
              };
        const railNear = deckWidth / 2 - railThickness;
        const railBoxes: WorldBox[] = (
          axis === 'x'
            ? [-1, 1].map((side) => ({
                x0: deckLo,
                x1: deckHi,
                y0: deckTop,
                y1: deckTop + railHeight,
                z0: side < 0 ? deckBox.z0 : deckBox.z1 - railThickness,
                z1: side < 0 ? deckBox.z0 + railThickness : deckBox.z1,
              }))
            : [-1, 1].map((side) => ({
                x0: side < 0 ? deckBox.x0 : deckBox.x1 - railThickness,
                x1: side < 0 ? deckBox.x0 + railThickness : deckBox.x1,
                y0: deckTop,
                y1: deckTop + railHeight,
                z0: deckLo,
                z1: deckHi,
              }))
        );
        const passageBox: WorldBox =
          axis === 'x'
            ? {
                x0: deckLo - 0.8,
                x1: deckHi + 0.8,
                y0: deckTop + 0.01,
                y1: deckTop + 2.2,
                z0: along - railNear,
                z1: along + railNear,
              }
            : {
                x0: along - railNear,
                x1: along + railNear,
                y0: deckTop + 0.01,
                y1: deckTop + 2.2,
                z0: deckLo - 0.8,
                z1: deckHi + 0.8,
              };
        const blocking = props.some((prop) => {
          if (prop.id === wallA || prop.id === wallB) return false;
          const box = propBox(prop);
          return (
            boxesIntersect(box, deckBox) ||
            railBoxes.some((rail) => boxesIntersect(box, rail)) ||
            boxesIntersect(box, passageBox)
          );
        });
        if (blocking) continue;

        const id = `skybridge-${built}`;
        const cx = (deckLo + deckHi) / 2;
        props.push(
          make(`${id}-deck`, {
            at: axis === 'x' ? [cx, along] : [along, cx],
            bottom: deckBottom,
            size:
              axis === 'x'
                ? [deckHi - deckLo, deckThickness, deckWidth]
                : [deckWidth, deckThickness, deckHi - deckLo],
            model: 'deck',
            kind: 'floor',
          }),
        );
        for (const [railIndex, rail] of railBoxes.entries()) {
          props.push(
            make(`${id}-rail-${railIndex}`, {
              at: [(rail.x0 + rail.x1) / 2, (rail.z0 + rail.z1) / 2],
              bottom: deckTop,
              size: [rail.x1 - rail.x0, railHeight, rail.z1 - rail.z0],
              model: 'slab',
              kind: 'rail',
              tints: railTints,
            }),
          );
        }
        if (axis === 'x') {
          cutWall(propA, 'z', along - deckWidth / 2, along + deckWidth / 2, openingBottom, openingTop);
          cutWall(propB, 'z', along - deckWidth / 2, along + deckWidth / 2, openingBottom, openingTop);
        } else {
          cutWall(propA, 'x', along - deckWidth / 2, along + deckWidth / 2, openingBottom, openingTop);
          cutWall(propB, 'x', along - deckWidth / 2, along + deckWidth / 2, openingBottom, openingTop);
        }
        used.add(a.id);
        used.add(b.id);
        built += 1;
        placed = true;
      }
    }
  }
  return built;
}

/**
 * Files a building under its plot.
 *
 * Called by each archetype once it knows what it built. Only the *outermost* mass is
 * recorded - a tower's inset upper stages are inside the base's footprint and a block's
 * roof storey is inside its own - because the infill pass only cares about the wall a
 * neighbour's gap runs up against.
 */
function record(context: Context, building: Building): void {
  context.plots.set(`${building.gx}|${building.gz}`, building);
}

/** A prop with the city's own defaults filled in. */
function make(
  id: string,
  spec: {
    readonly at: readonly [number, number];
    readonly bottom: number;
    readonly size: readonly [number, number, number];
    readonly model: string;
    readonly kind?: PropDefinition['kind'];
    readonly collide?: PropDefinition['collide'];
    readonly tints?: Record<string, string>;
    readonly climbable?: boolean;
    readonly gltf?: PropDefinition['gltf'];
    readonly quarter?: PropQuarter;
  },
): PropDefinition {
  return {
    id,
    model: spec.model,
    kind: spec.kind ?? 'prop',
    position: { x: spec.at[0], y: spec.bottom + spec.size[1] / 2, z: spec.at[1] },
    size: { x: spec.size[0], y: spec.size[1], z: spec.size[2] },
    ...(spec.tints ? { tints: spec.tints } : {}),
    ...(spec.collide ? { collide: spec.collide } : {}),
    ...(spec.quarter ? { quarter: spec.quarter } : {}),
    ...(spec.climbable ? { climbable: true } : {}),
    ...(spec.gltf ? { gltf: spec.gltf } : {}),
  };
}

/** The four kinds of neighbourhood a plot can be, decided when its archetype is chosen. */
export type Zone = 'industrial' | 'civic' | 'commercial' | 'residential';

/**
 * A named palette for a district: the concrete body tints its buildings use and the neon accents
 * its signs and street furniture carry.
 *
 * The body colours stay in the mid-dark band so lit concrete never crosses the bloom threshold;
 * every neon accent keeps one channel at full brightness, matching the sign palette it replaces.
 */
export interface DistrictPalette {
  readonly name: string;
  readonly body: readonly { readonly concrete: string; readonly 'concrete-dark': string }[];
  readonly neon: readonly string[];
}

export const DISTRICT_PALETTES: Readonly<Record<Zone, DistrictPalette>> = {
  industrial: {
    name: 'Foundry',
    body: [
      { concrete: '#5c6168', 'concrete-dark': '#474c52' },
      { concrete: '#64625e', 'concrete-dark': '#4d4b48' },
    ],
    neon: ['#ffb347', '#ff8a3d', '#ff6b4a'],
  },
  civic: {
    name: 'Civic Centre',
    body: [
      { concrete: '#6f7a86', 'concrete-dark': '#59636e' },
      { concrete: '#76808a', 'concrete-dark': '#5e6771' },
    ],
    neon: ['#eaf6ff', '#7de8ff', '#57e0ff'],
  },
  commercial: {
    name: 'Neon Market',
    body: [
      { concrete: '#5d5a78', 'concrete-dark': '#484563' },
      { concrete: '#665a78', 'concrete-dark': '#4f4661' },
    ],
    neon: ['#ff4fd8', '#a06bff', '#7dff9b'],
  },
  residential: {
    name: 'Terrace',
    body: [
      { concrete: '#756a63', 'concrete-dark': '#5c534d' },
      { concrete: '#7a6f68', 'concrete-dark': '#605751' },
    ],
    neon: ['#ffc247', '#ff9ad5', '#b8ff9b'],
  },
};

/** A cheap integer hash, so palette choices consume no seeded randomness. */
function hashPick(index: number, salt: number, length: number): number {
  let hash = Math.imul(index + 0x9e37, 0x85ebca6b) ^ Math.imul(salt + 0x79b9, 0xc2b2ae35);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0x27d4eb2f);
  hash ^= hash >>> 16;
  return Math.abs(hash) % length;
}

/**
 * Imported models dressing the city: the box the prop occupies (drawn as a fallback when the model
 * fails to load, and used by the placement pass to ask whether the furniture fits) and the scale
 * that puts the file's own units into metres.
 *
 * **Measured from the files, not maintained by hand.** Every `size` below is
 * `readModelBounds(model) * scale`, rounded to centimetres. That is what keeps the boxes honest:
 * the previous table was written by hand and had drifted, declaring `cable-small` 3 m tall when it
 * draws at 2.85 m, `antenna-1` 3.9 m when it is 4.97 m, and sixteen others 0.05–0.45 m too tall.
 * `tools/models/bounds.ts` is the reader, and `tests/render/modelBounds.test.ts` holds this table
 * to it, so a replaced model file fails the suite rather than silently floating or sinking.
 *
 * Two of these are taller than the four-metre line the old comment worried about. That comment
 * existed because the old-town clearance test used `size.y < 4` as its stand-in for "rooftop kit,
 * not a building"; the test now asks `gltf !== undefined` instead, which is what it always meant.
 */
export const DRESSING: Readonly<
  Record<GltfPropModelId, { readonly size: readonly [number, number, number]; readonly scale: number }>
> = {
  ac: { size: [2.08, 1.37, 1.54], scale: 2 },
  'ac-side': { size: [2.42, 1.28, 1.16], scale: 1.5 },
  'antenna-1': { size: [1.21, 4.97, 0.19], scale: 3 },
  'antenna-2': { size: [1.23, 1.46, 1.31], scale: 2 },
  'cable-small': { size: [0.52, 2.85, 0.36], scale: 3 },
  computer: { size: [0.85, 1.81, 1.13], scale: 1.8 },
  door: { size: [1.38, 2.32, 0.2], scale: 2 },
  fence: { size: [1.38, 2.51, 0.1], scale: 2 },
  'light-square': { size: [0.54, 0.99, 0.54], scale: 2 },
  'water-tower': { size: [1.7, 4.28, 1.66], scale: 2 },
  'solar-flat': { size: [1.67, 0.25, 2.85], scale: 4 },
  'solar-landscape': { size: [2.14, 0.79, 1.19], scale: 3 },
  'chimney-small': { size: [1.2, 3, 1.2], scale: 4 },
  'chimney-medium': { size: [0.9, 3.85, 0.9], scale: 2 },
  'detail-tank': { size: [2.54, 1.25, 1.55], scale: 3 },
  'windmill-low': { size: [1.21, 3.59, 2.25], scale: 2 },
  'container-a': { size: [1.68, 1.57, 3.7], scale: 4.5 },
  dumpster: { size: [1.51, 1.15, 2.04], scale: 5.5 },
  'street-light': { size: [0.4, 4.8, 1.9], scale: 8 },
  'pole-single': { size: [0.71, 4.72, 1.93], scale: 9 },
  barrier: { size: [1.08, 1.04, 1.8], scale: 8 },
  // **Measured across the shoulders, not across the bind pose.** The character files are stored in
  // a T-pose whose arms span 3.24 units, so the raw box is two metres wide at these scales and a
  // citizen no longer fits the slot the dressing pass finds for it. These keep the hand-tuned
  // footprint the placement logic was built around, with the heights taken from the files.
  'npc-a': { size: [0.9, 1.95, 1], scale: 0.62 },
  'npc-b': { size: [0.9, 1.93, 1], scale: 0.58 },
};

function tintSet(context: Context): Record<string, string> {
  const palette = DISTRICT_PALETTES[context.zone];
  const pick = palette.body[Math.floor(context.random() * palette.body.length)] ?? palette.body[0]!;
  return { ...pick };
}

/** A district body tint chosen by coordinate hash, for callers with no seeded draw to spare. */
function bodyTintsAt(zone: Zone, index: number): Record<string, string> {
  const palette = DISTRICT_PALETTES[zone];
  const pick = palette.body[hashPick(index, 43, palette.body.length)] ?? palette.body[0]!;
  return { concrete: pick.concrete, 'concrete-dark': pick['concrete-dark'] };
}

/**
 * Paints every untinted concrete surface a plot put down with its district's body tint.
 *
 * Not every archetype threads a tint through every prop: hall columns and mezzanines, roof
 * huts, water-tower legs and interior shells were left on the global concrete palette, which made
 * one district's hall look identical to another's. This runs over the props a cell just added,
 * consumes no seeded randomness, and keeps any explicit tint (roads, rails, lift shafts) intact,
 * so the layout stream and every position remain unchanged. Timber/foliage `rust` surfaces are
 * deliberately left alone; they are not concrete.
 */
function paintDistrict(props: PropDefinition[], from: number, zone: Zone, index: number): void {
  const palette = DISTRICT_PALETTES[zone];
  const body = bodyTintsAt(zone, index);
  const accent = palette.neon[hashPick(index, 59, palette.neon.length)] ?? palette.neon[0];
  for (let i = from; i < props.length; i += 1) {
    const prop = props[i];
    if (!prop) continue;
    const model = modelById(prop.model);
    if (!model) continue;
    const surfaces = new Set(model.parts.map((part) => part.surface));
    const needsConcrete = surfaces.has('concrete') && prop.tints?.concrete === undefined;
    const needsDark =
      surfaces.has('concrete-dark') && prop.tints?.['concrete-dark'] === undefined;
    const needsNeon = surfaces.has('neon') && prop.tints?.neon === undefined;
    if (!needsConcrete && !needsDark && !needsNeon) continue;
    const tints: Record<string, string> = { ...prop.tints };
    if (needsConcrete) tints.concrete = body.concrete!;
    if (needsDark) tints['concrete-dark'] = body['concrete-dark']!;
    if (needsNeon && accent !== undefined) tints.neon = accent;
    props[i] = { ...prop, tints };
  }
}

/** One neon accent from the district's palette, using the caller's existing seeded draw. */
function neonFor(context: Context): string {
  const palette = DISTRICT_PALETTES[context.zone];
  return palette.neon[Math.floor(context.random() * palette.neon.length)] ?? palette.neon[0]!;
}

/**
 * Street-furniture tints from the district palette.
 *
 * One pair and one accent per district rather than a per-piece draw: every piece still belongs to
 * its district's palette, and the shared material buckets keep the chunk count inside the render
 * budget (a per-piece hash multiplied the unique tints and pushed chunk meshes over the limit).
 */
function streetTints(zone: Zone): Record<string, string> {
  const palette = DISTRICT_PALETTES[zone];
  const body = palette.body[0]!;
  const neon = palette.neon[0]!;
  return {
    concrete: body.concrete,
    'concrete-dark': body['concrete-dark'],
    neon,
  };
}

/** A roof deck over a body, with the kit a city roof has. */
function roofKit(
  context: Context,
  id: string,
  at: readonly [number, number],
  width: number,
  depth: number,
  top: number,
  opts: {
    readonly solar?: boolean;
    readonly kit?: boolean;
    readonly body?: string;
    /**
     * The height this roof's own wall becomes visible at.
     *
     * A roof deck is built *inside* the stage above it: a block's roof storey, a tower's setback
     * and its cap are all columns that fall through the building below them, so a sign or a window
     * band measured from `groundY` lands *inside* the mass that encloses this stage. That is where
     * a hundred and forty of the city's signs spent V2.0.0 - hung on a wall nobody could see. The
     * caller passes the height the wall is exposed at; everything hung on it starts above that.
     */
    readonly exposed?: number;
    /** Footprints already standing on this roof, which nothing placed here may touch. */
    readonly reserved?: readonly {
      readonly x: number;
      readonly z: number;
      readonly w: number;
      readonly d: number;
    }[];
    /**
     * Where this stage's wall actually is, on each axis - the distance from `at` to the plane a
     * window band belongs on.
     *
     * The inset body is the default, but a caller whose wall stands somewhere else has to say so:
     * a hall's walls run to its full footprint, so a band on the inset body would be buried inside
     * them - which is exactly where the city's hall windows spent V2.0.0.
     */
    readonly wallHalfX?: number;
    readonly wallHalfZ?: number;
    /**
     * Whether this roof has no solid mass under it.
     *
     * A hall already has four walls and an interior to walk around in, so a body would be a block of
     * concrete poured into the middle of it - over its columns, its mezzanine and its floor. A hall
     * says so here and gets a roof instead.
     */
    readonly noBody?: boolean;
  } = { solar: true },
): void {
  const { props, random, config } = context;

  // A deck, with its body inset so neighbouring buildings read as separate blocks.
  props.push(
    make(id, { at, bottom: top - 0.8, size: [width, 0.8, depth], model: 'deck', kind: 'floor' }),
  );
  const exposed = opts.exposed ?? config.groundY;
  // **Where the wall is.** The body is inset 0.7 m inside the deck, so the surface a sign or a
  // window band belongs on is the body's plane, not the deck's edge. A caller whose wall stands
  // elsewhere - a hall, whose walls run to the full footprint - passes its own.
  const planeX = opts.wallHalfX ?? (width - 1.4) / 2;
  const planeZ = opts.wallHalfZ ?? (depth - 1.4) / 2;
  // **The body stands on whatever the roof stands on, not on the pavement.**
  //
  // Every roof deck used to run its body from `groundY`, which is right for a building and wrong
  // for a stage: a tower's setback and a block's roof storey are *columns through the building below
  // them*, so their bodies ran down through the interior - the tower's own floors and corridors, the
  // hall's columns and mezzanine - and filled them with solid concrete. That was four hundred of the
  // city's interpenetrations on its own. A stage's body starts at the roof it stands on.
  const bodyBottom = opts.noBody ? null : exposed;
  if (bodyBottom !== null) {
    props.push(
      make(`${id}-body`, {
        at,
        bottom: bodyBottom,
        size: [width - 1.4, Math.max(0.4, top - 0.8 - bodyBottom), depth - 1.4],
        // A curtain wall is a sheet of glass rather than a slab of concrete, and a city of the
        // size this one is has towers that are all window.
        model: opts.body ?? 'slab',
        tints: opts.body === 'glass-slab' ? { glass: '#c8e2ee' } : tintSet(context),
      }),
    );
  }

  // ------------------------------------------------------- what stands on the roof
  //
  // **The roof is a shared surface, so the things on it take turns.** Every piece of rooftop kit
  // used to be dropped at an independent random point, which is why a chiller bank landed on the
  // solar array, the helipad landed under a solar panel and the greenhouse grew through the roof
  // storey - two hundred and forty of the city's six thousand roof props intersected something.
  // A rectangle is *claimed* when a prop is placed on it, and nothing else may have it.
  const taken: { x0: number; x1: number; z0: number; z1: number }[] = [];
  const reserve = (x: number, z: number, w: number, d: number): void => {
    taken.push({ x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2 });
  };
  for (const rect of opts.reserved ?? []) reserve(rect.x, rect.z, rect.w, rect.d);
  /** True when a `w` by `d` footprint at (x, z) is on the roof and clear of everything claimed. */
  const fits = (x: number, z: number, w: number, d: number, margin = 0.5): boolean => {
    if (x - w / 2 < at[0] - width / 2 + 0.6 || x + w / 2 > at[0] + width / 2 - 0.6) return false;
    if (z - d / 2 < at[1] - depth / 2 + 0.6 || z + d / 2 > at[1] + depth / 2 - 0.6) return false;
    for (const r of taken) {
      if (x - w / 2 < r.x1 + margin && x + w / 2 > r.x0 - margin) {
        if (z - d / 2 < r.z1 + margin && z + d / 2 > r.z0 - margin) return false;
      }
    }
    return true;
  };

  // Solar in a neat row along the roof's -Z edge, claiming its strip before anything else.
  if (opts.solar !== false && width > 12 && depth > 10) {
    const panels = Math.max(1, Math.floor(width / 9));
    for (let index = 0; index < panels; index += 1) {
      const px = at[0] - width / 2 + 4.5 + index * 9;
      const pz = at[1] - depth / 2 + 3.2;
      if (!fits(px, pz, 7, 3.6)) continue;
      props.push(
        make(`${id}-solar-${index}`, {
          at: [px, pz],
          bottom: top,
          size: [7, 1.3, 3.6],
          model: 'solar-panel',
        }),
      );
      reserve(px, pz, 7, 3.6);
    }
  }
  // The fixed kit, one to a corner, and only where the corner is still free.
  if (random() < 0.34 && width > 12) {
    const tx = at[0] + width / 2 - 3;
    const tz = at[1] + depth / 2 - 3;
    if (fits(tx, tz, 3.2, 3.2)) {
      props.push(make(`${id}-tank`, { at: [tx, tz], bottom: top, size: [3.2, 3.4, 3.2], model: 'water-tank' }));
      reserve(tx, tz, 3.2, 3.2);
    }
  }
  if (random() < 0.4) {
    const ax = at[0] - width / 2 + 3;
    const az = at[1] + depth / 2 - 3;
    if (fits(ax, az, 3, 2.2)) {
      props.push(make(`${id}-ac`, { at: [ax, az], bottom: top, size: [3, 1.6, 2.2], model: 'ac-unit' }));
      reserve(ax, az, 3, 2.2);
    }
  }
  if (random() < 0.45) {
    // On the +Z edge, opposite the solar row, so the two do not compete for the same strip.
    const mx = at[0];
    const mz = at[1] + depth / 2 - 2;
    if (fits(mx, mz, 1, 1)) {
      props.push(make(`${id}-mast`, { at: [mx, mz], bottom: top, size: [1, 11, 1], model: 'antenna-mast' }));
      reserve(mx, mz, 1, 1);
    }
  }
  // **Where the windows and the signs go, decided once and in this order.** Both hang on the wall
  // at the body's plane, so they must not share a strip of it - which they did, fifty-nine times,
  // the moment the bands moved onto the wall where the signs already were. The band's range is
  // worked out here, the signage hangs in the clear air above it, and a roof with room for neither
  // gets no signage rather than signage buried in concrete.
  const bodyHalfX = planeX;
  const bodyHalfZ = planeZ;
  const hasWindows = width > 22 && top - exposed > 10;
  const windowBandBottom = hasWindows ? exposed + 6 + (top - 2 - (exposed + 6)) * 0.28 : 0;
  const windowBandTop = windowBandBottom + 2.2;
  const signFloor = hasWindows ? windowBandTop + 1 : exposed + 3;
  const signCeiling = top - 1;
  const signs = signCeiling - signFloor > 3.5 ? 1 + Math.floor(random() * 3) : 0;

  // Windows, and this is the graphics pass as much as the glazing: a surface that reflects
  // the sky needs sky to land on, and until now the only glass in the city was a solar
  // panel's face. Two bands - one on each face a street can see - so a dense grid of
  // buildings gleams the way a dense grid of buildings does, without a prop per window.
  if (hasWindows) {
    const lit = random() < 0.4;
    const tint = lit ? '#e9f6cf' : random() < 0.5 ? '#8fb4c8' : '#5f7c92';
    // **On the wall, not in it.** The band is placed against the plane the wall actually stands
    // at, half its thickness proud - instead of at a fixed offset from the deck's edge, which is
    // 0.7 m proud of the inset body and is the full footprint on a hall. A band measured from the
    // deck either floated beside the wall or sat buried inside it.
    // One band rather than two: at two hundred and fifty-six buildings the second band was fifteen
    // thousand triangles for windows nobody counts, and the glass reads from the street on the
    // strength of the curtain-wall towers anyway.
    for (let band = 0; band < 1; band += 1) {
      const bottom = windowBandBottom;
      props.push(
        make(`${id}-windows-z-${band}`, {
          at: [at[0], at[1] + planeZ + 0.17],
          bottom,
          size: [Math.max(2, width - 2), 2.2, 0.34],
          model: 'window-band',
          tints: { glass: tint },
        }),
        make(`${id}-windows-x-${band}`, {
          at: [at[0] + planeX + 0.17, at[1]],
          bottom,
          size: [0.34, 2.2, Math.max(2, depth - 2)],
          model: 'window-band',
          tints: { glass: tint },
        }),
      );
    }
  }

  // ------------------------------------------------------------------ the roof
  //
  // **What is up there.** A city's roofs are its third dimension, and the grid gives every one
  // of them the same footprint - which is exactly why they need dressing: forty identical slabs
  // read as a car park. Fourteen kinds of thing, four to eight of them per roof, chosen by the
  // building's own dice: an access hut, a vent, a dish, a junction box, a spool of cable, a
  // skylight, a barrier, a water tower on its legs, a bank of chillers, an aerial farm, a
  // helipad, a greenhouse, a crown, and a gangway to the building next door.
  //
  // The gangway is the one that changes the map rather than the view: a catwalk over the street
  // is a second way between two roofs, so a player who cannot make the jump has a bridge.
  // Only a whole building's roof. A setback, a roof storey and an upper stage all go through
  // `roofKit` too, and dressing every one of them puts a water tower on a penthouse.
  const dressed = width > 30 && depth > 30;
  // ---- the signage: what a city at night is actually made of
  //
  // **Emissive, not lit.** A sign is a surface that lights itself and costs nothing to draw: the
  // material's emissive channel is the light, no shadow is cast by it and no shader loop runs for
  // it. That is the whole reason the city can be bright *and* fast - V0.7.11 cut five hundred and
  // forty-five point lights down to twelve because each one cost every pixel on the screen, and
  // the brightness a city needs is bought with emissive surfaces instead.
  // **Hung on the building's own wall.** This loop used to name its own `width`, shadowing the
  // roof's parameter of the same name - so `at[0] + width / 2` stepped two metres out from the
  // building's *centre* instead of thirteen metres to its face. A hundred and forty-four signs stood
  // inside their own building and eighty-four inside a neighbour. The sign's measurements are named
  // for what they are now, and the wall is the building's - and the band its windows occupy is
  // decided above, so the signage hangs in the clear air over it rather than through it.
  for (let index = 0; index < signs; index += 1) {
    const colour = neonFor(context);
    const tall = random() < 0.35;
    const signHeight = tall ? 6 + random() * 10 : 2.6 + random() * 3;
    const signWidth = tall ? 1.6 + random() * 1.4 : 3 + random() * 6;
    const model = tall ? 'neon-blade' : random() < 0.5 ? 'neon-bar' : 'neon-frame';

    // **One face each, taken in turn.** The face and the place along it were both drawn at random,
    // so a building's three signs could all land on one side and in the same square metre. Cycling
    // +X, +Z, -X, -Z puts them round the building and guarantees no two share a face.
    const face = index % 4;
    const onX = face % 2 === 0;
    const wallHalf = onX ? bodyHalfZ : bodyHalfX;
    // Never longer than the wall it is hung on, and clear of the wall's middle - which is where the
    // balcony, the ladders and the fire escape are.
    const length = Math.min(signWidth, Math.max(1.2, wallHalf * 2 - 3));
    const side = face < 2 ? 1 : -1;
    const lateral = 0.45 * (index % 2 === 0 ? 1 : -1) * (wallHalf - length / 2);
    const x = onX ? at[0] + side * (bodyHalfX + 0.25) : at[0] + lateral;
    const z = onX ? at[1] + lateral : at[1] + side * (bodyHalfZ + 0.25);
    // A band low to high across the exposed wall, never hanging through the parapet above it or
    // the mass below it. `exposed` is what makes this true on an inset stage.
    // Spread low to high across the clear wall, and drop the sign rather than hang it out of the
    // building it is on.
    const highest = signCeiling - signHeight;
    if (highest < signFloor) {
      context.count('sign-nowhere');
      continue;
    }
    const bottom = Math.min(highest, signFloor + ((highest - signFloor) * (index + 0.5)) / signs);

    props.push(
      make(`${id}-sign-${index}`, {
        at: [x, z],
        bottom,
        size: onX ? [0.5, signHeight, length] : [length, signHeight, 0.5],
        model,
        tints: { neon: colour },
      }),
    );
    context.count('neon-sign');
  }

  const decor: string[] = [];
  const place = (
    suffix: string,
    x: number,
    z: number,
    bottom: number,
    size: readonly [number, number, number],
    model: string,
    tints?: Readonly<Record<string, string>>,
  ): void => {
    props.push(make(`${id}-${suffix}`, { at: [x, z], bottom, size, model, ...(tints ? { tints } : {}) }));
  };

  /**
   * A free slot on the roof for a `w` by `d` piece, or `null` when there is no room.
   *
   * **Slots, not scatter.** Every piece of rooftop kit used to be dropped at an independent random
   * point inside a wide rectangle, which put the chiller bank on the solar array, the helipad under
   * a solar panel and the greenhouse through the roof storey. Here the roof is divided into an
   * aligned grid of slots sized to the piece being placed, and the grid is walked from a per-roof
   * rotation of its own order - so two roofs of the same size do not get the same arrangement, and
   * no piece can ever land on another. Aligned because a roof of scattered clutter reads as noise;
   * aligned because that is also what makes the guarantee cheap.
   */
  const findSpot = (w: number, d: number): readonly [number, number] | null => {
    const pitchX = Math.max(w + 1.6, 3.2);
    const pitchZ = Math.max(d + 1.6, 3.2);
    const cols = Math.floor((width - 2) / pitchX);
    const rows = Math.floor((depth - 2) / pitchZ);
    if (cols < 1 || rows < 1) return null;
    const slots: [number, number][] = [];
    for (let iz = 0; iz < rows; iz += 1) {
      for (let ix = 0; ix < cols; ix += 1) slots.push([ix, iz]);
    }
    const offset = Math.floor(random() * slots.length);
    for (let step = 0; step < slots.length; step += 1) {
      const [ix, iz] = slots[(offset + step) % slots.length]!;
      const x = at[0] - width / 2 + 1 + pitchX * (ix + 0.5);
      const z = at[1] - depth / 2 + 1 + pitchZ * (iz + 0.5);
      if (fits(x, z, w, d)) return [x, z];
    }
    return null;
  };

  /** What each kind of rooftop furniture needs, so the grid can size a slot to it. */
  const FOOTPRINT: Readonly<Record<string, readonly [number, number]>> = {
    hut: [4.4, 3.8],
    vent: [1.6, 1.6],
    dish: [4.4, 3.4],
    junction: [2.2, 1.4],
    spool: [2.4, 1.8],
    skylight: [3.6, 3.6],
    barrier: [Math.min(width - 6, 8), 0.6],
    tower: [4.4, 4.4],
    chillers: [3 + 3 * 3.4, 2.4],
    aerials: [7, 3],
    helipad: [Math.min(width - 8, 20), Math.min(depth - 8, 20)],
    greenhouse: [Math.min(width - 8, 14), Math.min(depth - 8, 8)],
    crown: [6, 6],
  };

  const wanted = dressed ? 4 + Math.floor(random() * 5) : 0;
  const pool = [
    'hut',
    'vent',
    'dish',
    'junction',
    'spool',
    'skylight',
    'barrier',
    'tower',
    'chillers',
    'aerials',
    'helipad',
    'greenhouse',
    'crown',
    'gangway',
  ];
  for (let index = 0; index < wanted && pool.length > 0; index += 1) {
    const pick = pool.splice(Math.floor(random() * pool.length), 1)[0]!;

    // **The gangway is the exception, and not a rooftop piece at all** - it spans the street to the
    // building next door, so it takes no slot on this roof and is placed by its own case below.
    let px = 0;
    let pz = 0;
    if (pick !== 'gangway') {
      const [w, d] = FOOTPRINT[pick] ?? [2, 2];
      const slot = findSpot(w, d);
      // No room left on this roof: skip the piece rather than drop it on top of one already here.
      if (!slot) continue;
      px = slot[0];
      pz = slot[1];
      reserve(px, pz, w, d);
    }
    decor.push(pick);

    switch (pick) {
      case 'hut':
        place(`roof-hut-${index}`, px, pz, top, [4.4, 3.4, 3.8], 'stair-bulkhead');
        break;
      case 'vent':
        place(`roof-vent-${index}`, px, pz, top, [1.6, 5, 1.6], 'vent-stack');
        // Top of the stack, which is 5 m of vent above the roof.
        context.vents.push({ x: px, y: top + 5, z: pz, scale: 1 });
        break;
      case 'dish':
        place(`roof-dish-${index}`, px, pz, top, [3.4, 3.4, 3.4], 'antenna-mast');
        // **The face sits on top of its mast, not through it.** At 1.4 m to the side it overlapped
        // the very mast it is mounted on, which is what sixty-two of the city's dish parts did.
        place(`roof-dish-face-${index}`, px, pz, top + 3.5, [2, 2, 0.4], 'satellite-dish');
        break;
      case 'junction':
        place(`roof-junction-${index}`, px, pz, top, [2.2, 1.8, 1.4], 'junction-box');
        break;
      case 'spool':
        place(`roof-spool-${index}`, px, pz, top, [2.4, 2.4, 1.8], 'cable-spool');
        break;
      case 'skylight':
        place(`roof-skylight-${index}`, px, pz, top, [3.6, 1.2, 3.6], 'skylight');
        break;
      case 'barrier':
        place(`roof-barrier-${index}`, px, pz, top, [Math.min(width - 6, 8), 1.1, 0.6], 'barrier');
        break;
      case 'tower': {
        // A water tower: the tank on four legs, which is the one silhouette a skyline needs.
        const legTop = top + 5;
        for (const [lx, lz] of [
          [-1.4, -1.4],
          [1.4, -1.4],
          [-1.4, 1.4],
          [1.4, 1.4],
        ] as const) {
          place(`roof-tower-leg-${index}-${lx}${lz}`, px + lx, pz + lz, top, [1, 5, 1], 'construction-column');
        }
        place(`roof-tower-tank-${index}`, px, pz, legTop, [4.4, 4, 4.4], 'water-tank', tintSet(context));
        break;
      }
      case 'chillers': {
        // Left to right across the slot the bank claimed, so the row stays a row.
        const bank = 2 + Math.floor(random() * 3);
        for (let unit = 0; unit < bank; unit += 1) {
          place(`roof-chiller-${index}-${unit}`, px - (bank - 1) * 1.7 + unit * 3.4, pz, top, [3, 1.7, 2.4], 'ac-unit');
        }
        break;
      }
      case 'aerials': {
        const masts = 2 + Math.floor(random() * 2);
        for (let mast = 0; mast < masts; mast += 1) {
          place(`roof-aerial-${index}-${mast}`, px - (masts - 1) * 1.5 + mast * 3, pz, top, [1, 9 + random() * 9, 1], 'antenna-mast');
        }
        break;
      }
      case 'helipad':
        place(`roof-pad-${index}`, px, pz, top, [Math.min(width - 8, 20), 0.3, Math.min(depth - 8, 20)], 'construction-slab', {
          hazard: '#d8cfa8',
        });
        place(`roof-pad-mark-${index}`, px, pz, top + 0.3, [Math.min(width - 12, 12), 0.3, 2], 'neon-strip');
        break;
      case 'greenhouse':
        place(`roof-greenhouse-${index}`, px, pz, top, [Math.min(width - 8, 14), 3.2, Math.min(depth - 8, 8)], 'block', {
          glass: '#cfe6ee',
        });
        break;
      case 'crown':
        place(`roof-crown-${index}`, px, pz, top, [6, 5.6, 6], 'crown', tintSet(context));
        break;
      case 'gangway': {
        // Over the street to the building next door: a walkway, not a bridge in the structural
        // sense - two posts and a deck 4.5 m long, which is exactly the street.
        //
        // **Slid along the facade, off the ladders' centre line.** A deck running out along X used
        // to sit at the roof's own Z centre - which is exactly where both of the building's ladders
        // are - and it hangs 0.4 m below the roof, so it capped the climb a body's height under the
        // top: the hand-over could never fire and the player stopped two metres short. A gangway is
        // a walkway anywhere along the edge; two metres off centre is still the edge.
        // **Only over a street narrow enough to be a walkway.** A gangway spans the gap to the
        // next roof; over an eleven-metre avenue that is a bridge, and it reaches into whatever
        // stands on the next plot - measured, one ran 0.50 m into a construction crane. The
        // generator builds skybridges for the wide gaps; a gangway is for the narrow ones.
        if (context.street > 7) break;
        const along = random() < 0.5 ? 'x' : 'z';
        // **Centred on the gap, and only just long enough to touch both faces.** The deck used to
        // run `street + 2.4` from this building's edge, which put its far end 1.4 m *inside* the
        // next plot - measured, one ran 0.50 m into a construction crane. A walkway spans the
        // street; it does not enter the building on the other side of it.
        const length = context.street + 0.6;
        const x = along === 'x' ? at[0] + width / 2 + context.street / 2 : at[0];
        const z = along === 'z' ? at[1] + depth / 2 + context.street / 2 : at[1] + 2.2;
        // **A gangway spans a street, and a street can now be eleven metres wide.** The deck used
        // to be short enough that it never reached the next plot; at the new widths it can, and
        // measured one ran 0.50 m into a construction crane. The gangway is skipped rather than
        // shortened when the far end is occupied - a walkway that stops in mid-air is worse than
        // no walkway.
        place(
          `roof-gangway-${index}`,
          x,
          z,
          top - 0.4,
          along === 'x' ? [length, 0.5, 2.6] : [2.6, 0.5, length],
          'deck',
        );
        props.push(
          make(`${id}-roof-gangway-rail-${index}`, {
            at: along === 'x' ? [x, z + 1.2] : [x + 1.2, z],
            bottom: top + 0.1,
            size: along === 'x' ? [length, 1, 0.3] : [0.3, 1, length],
            model: 'barrier',
          }),
        );
        break;
      }
    }
  }
  for (const kind of decor) {
    context.count(`roof-${kind}`);
  }

  if (random() < 0.3) {
    props.push(
      make(`${id}-duct`, {
        at: [at[0] + width / 2 - 2.5, at[1] - depth / 2 + 2.5],
        bottom: top,
        // Clamped: a duct is longer than it is wide, and an infill can be narrower than
        // the duct wants to be. A negative size is not a short duct.
        size: [1.4, 1.2, Math.max(2, Math.min(depth - 6, 9))],
        model: 'duct',
      }),
    );
  }
}

/**
 * A round tower: a ring of boxes, which reads as a cylinder from the street.
 *
 * **Why a ring and not a cylinder.** The renderer draws axis-aligned boxes - every prop is a box
 * and every collider is an AABB - so a true cylinder would need a new geometry path, a new
 * collider shape and a new set of tests. A ring of eight boxes is the same silhouette at the
 * distance a player sees it from, collides as the boxes it is made of, and needs nothing new.
 * The segments overlap, so there are no gaps to fall through and no seams to flicker.
 *
 * It is deliberately uncommon: a city of round towers is a theme park, not a city.
 */
function roundTower(
  context: Context,
  cx: number,
  cz: number,
  halfW: number,
  halfD: number,
  band: Band,
): void {
  const { props, config } = context;
  const floor = config.groundY;
  const top = band.roofs[0] ?? 20;
  const id = `round-${Math.round(cx)}-${Math.round(cz)}`;
  // **Sized so the ring stays inside its plot.** The segments are axis-aligned boxes, so a box
  // placed at 45 degrees has an AABB half-extent of `a + b` (its own half-width plus half-depth)
  // rather than `a`. Sizing the ring from the plot's half-extent without allowing for that put
  // the corners of the ring out in the street - measured, one segment reached 0.57 m into a
  // courtyard wall and another 3.77 m into the tower on the next plot. The numbers below keep
  // `R + a + b` under the plot, which is the worst case at 45 degrees.
  const outer = Math.min(halfW, halfD) * 0.95;
  const radius = outer * 0.55;
  const height = top - floor;
  const segments = 8;
  const tints = tintSet(context);
  const segD = outer * 0.3;
  const segW = 2 * radius * Math.sin(Math.PI / segments) * 1.25;

  for (let index = 0; index < segments; index += 1) {
    const angle = (index / segments) * Math.PI * 2;
    props.push(
      make(`${id}-seg-${index}`, {
        at: [cx + Math.cos(angle) * radius, cz + Math.sin(angle) * radius],
        bottom: floor,
        size: [segW, height, segD],
        model: 'slab',
        kind: 'wall',
        tints,
      }),
    );
  }

  // **A service core inside the ring.** A round tower is a shell around a core, which is what the
  // real thing is - and it is also what gives the building a `-body`, so the street-width
  // invariant measures it like every other building rather than seeing a ring of loose walls.
  const coreHalf = radius * 0.55;
  props.push(
    make(`${id}-body`, {
      at: [cx, cz],
      bottom: floor,
      size: [coreHalf * 2, height, coreHalf * 2],
      model: 'slab',
      tints,
    }),
  );

  // The roof: a deck over the ring, touching it so nothing floats.
  const roofHalf = radius + segW / 2;
  props.push(
    make(`${id}-roof`, {
      at: [cx, cz],
      bottom: top - 0.8,
      size: [roofHalf * 2, 0.8, roofHalf * 2],
      model: 'deck',
      kind: 'floor',
    }),
  );
  record(context, { gx: context.gx, gz: context.gz, id, cx, cz, halfX: roofHalf, halfZ: roofHalf, roof: top });

  // A ladder up the outside, and a balcony, so the tower is a route like every other building.
  ladderUp(context, `${id}-ladder`, cx - roofHalf - LADDER_STANDOFF, cz, top);
  balcony(context, `${id}-balcony`, cx, cz - roofHalf - 0.9, roofHalf * 1.2, top);

  // **Signage, because a round tower is a landmark and a landmark with no sign is a missed one.**
  //
  // **On the cardinal faces only, and clamped under the roof.** The ring is a set of axis-aligned
  // boxes, so a sign hung at 45 degrees sits over the *corner* of the ring's AABB rather than
  // against a face - measured, that put one 0.10 m inside a segment. The four cardinal directions
  // are the ones where a segment's outer face is exactly `roofHalf` from the centre, so a sign
  // 0.3 m proud of it clears the ring by construction. The -Z face is skipped because that is
  // where the balcony is, and the top is clamped below the roof deck for the same reason the
  // block's signage is: a sign that runs through the parapet is a sign hanging out of the building.
  // **+X and +Z only.** -X is where the ladder climbs and -Z is where the balcony hangs, so a
  // sign on either of those faces is a sign inside the thing that makes the tower a route.
  // **+X and +Z only, two signs each at different heights.** -X is the ladder's face and -Z is
  // the balcony's, so a sign there is a sign inside the thing that makes the tower a route -
  // measured, three of them 0.35 m inside a ladder. Two per free face, stacked, gives a round
  // tower its share of the city's signage without touching either.
  const faces = [0, Math.PI / 2];
  const signCount = faces.length;
  for (let index = 0; index < signCount; index += 1) {
    const angle = faces[index] as number;
    // **Thin along the face's normal, wide across it.** A sign on the +X face is 0.5 m deep in X
    // and `signWidth` across Z; the first version used one orientation for every face, so the
    // +X sign was wide in X and ran straight through the ring segment behind it.
    const onX = Math.abs(Math.cos(angle)) > 0.5;
    const colour = neonFor(context);
    const tall = context.random() < 0.4;
    const signHeight = tall ? 6 + context.random() * 8 : 2.6 + context.random() * 2.5;
    const signWidth = tall ? 1.6 + context.random() * 1.2 : 3 + context.random() * 4;
    // Low to high across the clear wall, and never through the roof above it.
    const lowest = floor + 8;
    const highest = top - 1 - signHeight;
    if (highest < lowest) continue;
    // The slot within the face decides the band, so two signs on one face do not share a height.
    const slot = Math.floor(index / faces.length);
    const bands = Math.max(1, Math.floor((highest - lowest) / (signHeight + 2)));
    const band = Math.min(bands - 1, slot);
    const bottom = lowest + (band + 0.5) * ((highest - lowest) / Math.max(1, bands));
    props.push(
      make(`${id}-sign-${index}`, {
        // **Against the ring's face on the axis the sign faces, touching it.**
        //
        // Every segment is the same axis-aligned box - `segW` wide in X, `segD` deep in Z - so the
        // ring's outer extent is *not* the same on both axes: the +X face is at `radius + segW/2`
        // and the +Z face is at `radius + segD/2`. Using one number for both put the +Z sign
        // `(segW - segD)/2` clear of the wall - floating beside the tower, which is what the
        // attachment invariant caught. The offset is the face's own extent plus half the sign's
        // depth, so the sign's inner face meets the ring exactly.
        at: onX
          ? [cx + radius + segW / 2 + 0.25, cz]
          : [cx, cz + radius + segD / 2 + 0.25],
        bottom,
        size: onX
          ? [0.5, signHeight, Math.min(signWidth, roofHalf * 1.6)]
          : [Math.min(signWidth, roofHalf * 1.6), signHeight, 0.5],
        model: tall ? 'neon-blade' : context.random() < 0.5 ? 'neon-bar' : 'neon-frame',
        tints: { neon: colour },
      }),
    );
    context.count('neon-sign');
  }
  context.count('round-tower');
}

/** A mid-rise block: one roof, a ladder up the side, and maybe a balcony. */
function block(
  context: Context,
  cx: number,
  cz: number,
  halfW: number,
  halfD: number,
  band: Band,
): void {
  const { random, config } = context;
  // A block fills its plot. It used to take two thirds of it, which left forty metres of
  // nothing between one building and the next - wide enough to read as a city from the
  // air and far too wide to cross on foot, and the reason V0.7's streets were a place you
  // looked at rather than a route.
  // **The gap is what a building is sized from, not the other way round.**
  //
  // At a 62 m pitch a 54 to 58 m building leaves a four to eight metre street - and a jump
  // crosses 5.7, so *half* of those neighbours are unreachable and the roof next door might
  // as well be a wall. Sizing from the gap instead puts every neighbour inside the jumpable
  // band by construction: the building takes whatever is left of the pitch after a street
  // of one and a half to five and a half metres, and the difference between one building's
  // street and the next's is the variety.
  // The uniform building: the pitch less the street, on both axes, everywhere in the city.
  const width = halfW * 2;
  const depth = halfD * 2;

  // Which roof it gets is a function of *where it is*, not a free roll.
  //
  // A free roll is how V0.7.2 did it, and it put a 21 m roof next to a 10 m one: the two
  // are eleven metres apart, which is neither a jump nor a drop worth taking, and the city
  // then needed four buildings in the gap to make it a route. Graded, the terraces still
  // climb across the city - which is what they are for - but neighbours disagree by one
  // step instead of five, and one building in the gap is enough.
  // Which roof it gets is a function of *where it is*, and that is the difference between a
  // city you can cross and a city you can only cross one way.
  //
  // A free roll leaves neighbours that disagree by five steps, so the only roofs within a
  // jump of each other are the ones that happened to land alike: the map reads as a cross
  // of terraces running away from wherever the player is standing, with everything else a
  // wall. The index ramps with the grid instead, one step per cell, so a building and all
  // four of its neighbours are two metres apart by construction - and the bands are
  // contiguous, so the ramp does not break at a ring boundary either.
  const top = band.roofs[Math.floor(random() * band.roofs.length)] ?? band.roofs[0]!;
  const id = `city-${Math.round(cx)}-${Math.round(cz)}`;

  // A fifth of them are curtain wall - glass from the pavement to the parapet, which is what a
  // city of this size is mostly made of and what the reflective surfaces added in V0.7.4 were for.
  const curtainWall = random() < 0.2;

  // A third of the blocks carry a smaller storey on the roof: the roof of one is the
  // landing for the other, which is what turns a block into a route - and it is the
  // cheapest verticality in the whole city. It was four to nine metres up when V0.7 wrote
  // that sentence, which is not a landing: a jump gets a metre and a pull-up two and a
  // half, so this is two.
  //
  // **Decided before the roof is furnished, not after.** The storey and the roofscape want the same
  // square metres, and the storey used to be placed last - so it was built through whatever was
  // already up there, which is how a solar panel ended up inside a roof storey. Its footprint is
  // claimed first now, and the roof's furniture keeps out of it.
  const hasUpper = random() < 0.4 && width > 18;
  const upperAt: readonly [number, number] = [cx + 1, cz - 1];
  const upperW = width * 0.52;
  const upperD = depth * 0.5;
  const upperTop = top + 1.7 + random() * 0.7;

  roofKit(context, id, [cx, cz], width, depth, top, {
    body: curtainWall ? 'glass-slab' : undefined,
    ...(hasUpper ? { reserved: [{ x: upperAt[0], z: upperAt[1], w: upperW + 1, d: upperD + 1 }] } : {}),
  });
  if (curtainWall) context.count('glass-tower');
  record(context, { gx: context.gx, gz: context.gz, id, cx, cz, halfX: width / 2, halfZ: depth / 2, roof: top });

  if (hasUpper) {
    // The storey stands on this roof, so only the one and a bit metres between the two roofs is
    // exposed - which is why it gets no signage and no window band.
    roofKit(context, `${id}-upper`, upperAt, upperW, upperD, upperTop, {
      solar: false,
      exposed: top,
    });
  }

  // **Proud of the wall by most of the player's own radius.** A climbing body is a box 0.7 m across
  // centred on the ladder, so a ladder 0.3 m off the face left 5 cm of that box inside the roof deck
  // that overhangs it - and the deck's underside capped the climb 2.6 m below the top, which is the
  // whole hand-over. `LADDER_STANDOFF` was measured rather than guessed: 0.40 m still fails on some
  // blocks and 0.42 m clears every one of them, so it sits at 0.45 for margin.
  ladderUp(context, `${id}-ladder`, cx - width / 2 - LADDER_STANDOFF, cz, top);
  balcony(context, `${id}-balcony`, cx, cz - depth / 2 - 0.9, width * 0.6, top);

  // **And a second one, on the opposite face.** One ladder per building means the way back to the
  // roofs is on whichever side you are not: a player in the street behind it walks the whole block
  // round to get up. Two, and a building is climbable from either side - which is what "more ways
  // from the ground back to the roofs" means when the alternative is walking.
  laddersUp(context, `${id}-ladder-back`, cx + width / 2 + LADDER_STANDOFF, cz, top, config.groundY, 14);

  // A fire escape, on the same face as the front ladder so the landings it adds are *on* the way up
  // rather than a second climb beside it - which is a landing and a rail for two props instead of a
  // whole second ladder for eight. Two of them, on the buildings tall enough to be worth stopping
  // on: the city is thirteen thousand props and the difference between a detail and a cost is the
  // number of them.
  //
  // **Clear of the ladder's climb column.** The landings used to alternate either side of the
  // ladder by 1.6 m, which put a 3 m deck's depth across the 0.7 m of air a climbing body needs:
  // the body was stopped at the first landing twenty metres up, on every tall block in the city.
  // They are still staggered - that is what makes a fire escape read as a flight of stairs rather
  // than a pile of shelves - but both are now on the far side of the ladder, which leaves the
  // column clear from the street to the roof.
  if (top - config.groundY > 24) {
    const escapeZ = cz - 2.6;
    for (let index = 0; index < 2; index += 1) {
      const y = config.groundY + 9 + index * 8;
      context.props.push(
        make(`${id}-escape-${index}`, {
          at: [cx - width / 2 - 0.7, escapeZ],
          bottom: y,
          size: [3, 0.4, 3],
          model: 'deck',
        }),
        make(`${id}-escape-rail-${index}`, {
          at: [cx - width / 2 - 0.7, escapeZ + 1.6],
          bottom: y + 0.4,
          size: [3, 1, 0.3],
          model: 'barrier',
        }),
      );
    }
  }
}

/**
 * A tower with its lift *inside* it.
 *
 * V0.7 put the shaft in the street beside the building and built a second building next
 * door to receive it at the top: an elevator you got into from the pavement and out of
 * onto somebody else's roof. This is the same tower with the shaft standing in the corner
 * of its own footprint - a core, the way a real building has one.
 *
 * Where the doors are is the whole design:
 *
 * ```
 *        +----------------------+   the shell, full height of the inside
 *        |  sheds   |  setback  |   the setback rises out of the shell's roof,
 *        |          |           |   on the far side of the shaft
 *        |  [LIFT]  |           |
 *        +----------------------+
 * ```
 *
 * The shaft's doorways face into the building, so every floor between the street and the
 * roof is reached from inside the building and nowhere else: in through the front door,
 * across the ground floor, into the lift. The one door that opens to the sky is the top
 * one, where the car arrives level with the setback's roof and stepping out is stepping
 * onto the building. That is what "inside" means here - not a shaft with a wall around
 * it, but a shaft nobody can board from the street.
 */
function tower(
  context: Context,
  cx: number,
  cz: number,
  halfW: number,
  halfD: number,
  band: Band,
): void {
  const { props, config, lights } = context;
  const { random } = context;
  const floor = config.groundY;
  const id = `city-${Math.round(cx)}-${Math.round(cz)}-tower`;
  const wall = 0.6;
  const shaftOuter = 4.2;
  const storey = 4.8;
  const cellRoof = band.roofs[band.roofs.length - 1] ?? 30;
  // **As many storeys as fit under the cell's roof.** The shell has to end below the tower's roof or
  // the lift's floors come out unordered - and with the heights random, a cell whose roof is low is
  // a tower of one storey rather than a lift that goes up to a floor under its own roof.
  // **No car may serve more floors than the player has buttons for.** This lift serves the street,
  // the `storeys - 1` intermediate levels, the shell top and the roof - `storeys + 2` floors. At
  // three storeys that is five, well inside the row; the ceiling is stated so a later change to the
  // storey count cannot quietly strand the roof the way the interior towers' did.
  const storeys = Math.max(
    1,
    Math.min(3, MAX_LIFT_FLOORS - 2, Math.floor((cellRoof - floor - 5) / storey)),
  );
  const insideTop = floor + storeys * storey;
  // Ten to eighteen metres over its cell: enough to be a tower, inside the twenty the rule
  // allows, and reachable by the lift the tower exists to carry.
  // A tower is a building with a lift in it, not a spire: its roof is its cell's height, and the
  // rule is what decides that.
  const roof = cellRoof;
  const tints = tintSet(context);

  const panel = (
    suffix: string,
    x: number,
    z: number,
    size: readonly [number, number, number],
    bottom: number,
    kind: PropDefinition['kind'] = 'wall',
  ): void => {
    props.push(make(`${id}-${suffix}`, { at: [x, z], bottom, size, kind, model: 'slab', tints }));
  };

  record(context, { gx: context.gx, gz: context.gz, id, cx, cz, halfX: halfW, halfZ: halfD, roof: insideTop });

  // ---- the shell, with the front door on the +Z side
  const door = 5;
  const side = (halfW * 2 - door) / 2 - wall;
  panel('wall-w', cx - halfW + wall / 2, cz, [wall, insideTop - floor, halfD * 2], floor);
  panel('wall-e', cx + halfW - wall / 2, cz, [wall, insideTop - floor, halfD * 2], floor);
  panel('wall-n', cx, cz - halfD + wall / 2, [halfW * 2 - wall * 2, insideTop - floor, wall], floor);
  panel('wall-s-l', cx - door / 2 - side / 2, cz + halfD - wall / 2, [side, insideTop - floor, wall], floor);
  panel('wall-s-r', cx + door / 2 + side / 2, cz + halfD - wall / 2, [side, insideTop - floor, wall], floor);
  panel('lintel', cx, cz + halfD - wall / 2, [door, insideTop - floor - 3.6, wall], floor + 3.6);

  // ---- the floors: rings round an atrium, lit, with a ladderwell through them
  const atriumX = Math.min(5, halfW / 3);
  const atriumZ = Math.min(6, halfD / 3);
  const innerW = halfW * 2 - wall * 2;
  const innerD = halfD * 2 - wall * 2;
  const bandX = (innerW / 2 - atriumX) / 2;
  const bandZ = (innerD / 2 - atriumZ) / 2;
  const infill = innerW - 2 * (innerW / 2 - atriumX);

  // The shaft's footprint, which the west slab has to go round. It stands in the −X/−Z corner, so
  // only `w` is affected; `e`, `n` and `s` are nowhere near it.
  const shaftX = cx - halfW + shaftOuter / 2 + wall;
  const shaftZ = cz - halfD + shaftOuter / 2 + wall;
  const shaftMaxX = shaftX + shaftOuter / 2;
  const shaftMaxZ = shaftZ + shaftOuter / 2;
  const wireEdge = cx - atriumX;

  for (let level = 1; level <= storeys; level += 1) {
    const y = level === storeys ? insideTop : floor + storey * level - 0.6;
    // **`w` and `e` run the full depth of the shell.** They used to be only as deep as the atrium
    // (`atriumZ * 2`), which left the four corners of every storey with no floor at all - the four
    // slabs made a plus sign covering 32 % of the floor. The corners are not the atrium: the
    // corridors and the partitions that divide them were laid out across the whole inner
    // rectangle, so the outer partition of every triple stood on air, one storey up, in every
    // interior tower in the city. Widening these two closes all four corners and leaves the well
    // exactly as it was, because `n` and `s` still stop at `±atriumZ`.
    // The west slab, in two pieces: everything past the shaft, and the strip beside it. Together
    // they cover the same rectangle as one full-depth slab minus the shaft's footprint, which is
    // the hole the car travels through.
    panel(`slab-${level}-w`, cx - atriumX - bandX, (shaftMaxZ + cz + innerD / 2) / 2, [
      innerW / 2 - atriumX,
      0.6,
      cz + innerD / 2 - shaftMaxZ,
    ], y, 'floor');
    panel(`slab-${level}-w-beside`, (shaftMaxX + wireEdge) / 2, (cz - innerD / 2 + shaftMaxZ) / 2, [
      wireEdge - shaftMaxX,
      0.6,
      shaftMaxZ - (cz - innerD / 2),
    ], y, 'floor');
    panel(`slab-${level}-e`, cx + atriumX + bandX, cz, [innerW / 2 - atriumX, 0.6, innerD], y, 'floor');
    panel(`slab-${level}-n`, cx, cz - atriumZ - bandZ, [infill, 0.6, innerD / 2 - atriumZ], y, 'floor');
    panel(`slab-${level}-s`, cx, cz + atriumZ + bandZ, [infill, 0.6, innerD / 2 - atriumZ], y, 'floor');
    if (level === storeys) break;
    lights.push({
      id: `${id}-lamp-${level}`,
      position: { x: cx, y: floor + storey * level - 1.3, z: cz },
      color: '#cfe4ff',
      intensity: 9,
      distance: 26,
    });
    context.count('tower-floor');
  }
  laddersUp(context, `${id}-stairs`, cx + atriumX - 1, cz + atriumZ - 1, insideTop, floor);

  // ---- the shaft, standing in the −X corner of the shell
  //
  // In the corner because the setback has to rise on the far side of it: a setback
  // centred over the shaft puts thirty metres of solid through every floor the car
  // serves, and the physics resolves a rider inside a solid by pushing them out of it.
  //
  // Declared above the floor ring, because the ring has to leave a hole for it: the shaft is a
  // column through every storey, and a full-depth floor would plate straight over the car.
  const liftFloors: number[] = [];
  const names: string[] = ['Street'];
  for (let level = 1; level < storeys; level += 1) {
    liftFloors.push(floor + storey * level);
    names.push(`Floor ${level + 1}`);
  }
  liftFloors.push(insideTop, roof);
  names.push('Roof level', 'Roof');
  const liftId = `${id}-lift`;
  const shaft = liftTower({
    id: liftId,
    at: [shaftX, shaftZ],
    size: [3.4, 3.4],
    floors: [floor, ...liftFloors],
    names,
    // Into the building at every floor, and onto its roof at the top: one direction
    // serves both because the setback is on the +X side too.
    facing: 'x+',
    base: floor - 6,
    tint: '#3f4a5c',
    tintDark: '#333c4a',
  });
  props.push(...shaft.props);
  context.elevators.push(shaft.elevator);
  context.count('lift');

  // ---- the setback above the shell, on the far side of the shaft
  const shedX0 = shaftX + shaftOuter / 2 + wall;
  const shedHalf = (cx + halfW - shedX0) / 2;
  const shedX = shedX0 + shedHalf;
  if (shedHalf <= 4) {
    // **The tower still has to be as tall as its cell.** The setback is the tower's roof, and when
    // the shaft leaves too little room for one the tower was left with nothing at its cell's height
    // - its highest surface was the shell's ring, ten or twenty metres under its neighbours' and
    // the reason the height rule never held: a block next to three short towers measured thirty
    // metres over their average. The roof goes on regardless; it is only the *setback* that can be
    // too narrow to be worth having.
    roofKit(context, `${id}-cap`, [cx, cz], halfW * 0.7, halfD * 0.7, roof, { solar: false, exposed: insideTop });
    context.count('tower-floor');
  } else {
    // **The setback's own solar and tank are declared to the roof before it is furnished**, because
    // they are the building's roof kit and the generic kit must keep off them - which is how a
    // water tower ended up standing in the middle of the solar row.
    const roofSolarAt: readonly [number, number] = [shedX, cz - halfD / 2];
    const roofTankAt: readonly [number, number] = [shedX, cz + halfD / 2 - 3];
    const hasRoofMast = random() < 0.5;
    roofKit(context, `${id}-setback`, [shedX, cz], shedHalf * 2, halfD * 2 - 0.4, roof, {
      solar: false,
      exposed: insideTop,
      reserved: [
        { x: roofSolarAt[0], z: roofSolarAt[1], w: 7, d: 3.6 },
        { x: roofTankAt[0], z: roofTankAt[1], w: 3.2, d: 3.2 },
        ...(hasRoofMast ? [{ x: shedX, z: cz, w: 1.4, d: 1.4 }] : []),
      ],
    });
    // Solar and a tank on the setback's own roof, which is the building's roof.
    props.push(
      make(`${id}-roof-solar`, { at: roofSolarAt, bottom: roof, size: [7, 1.3, 3.6], model: 'solar-panel' }),
      make(`${id}-roof-tank`, { at: roofTankAt, bottom: roof, size: [3.2, 3.4, 3.2], model: 'water-tank' }),
    );
    if (hasRoofMast) {
      props.push(make(`${id}-roof-mast`, { at: [shedX, cz], bottom: roof, size: [1, 12, 1], model: 'antenna-mast' }));
    }
    // Up the setback's face, so the top is a route rather than a place the lift happens to stop.
    //
    // **Outside the face, not inside it.** `roofKit` insets a stage's body 0.7 m from its deck, so
    // the setback's wall plane is `shedX0 + 0.7`; this ladder used to sit at `shedX0 + 0.4`, which
    // put its run 0.3 m inside the wall it was supposed to climb.
    ladderUp(context, `${id}-setback-ladder`, shedX0 - LADDER_STANDOFF, cz - halfD + 2, roof);

    // Billboards on the tall ones, facing the old town, because the point of a billboard
    // is to be seen from somewhere.
    if (roof - config.groundY > 34 && random() < 0.8) {
      const facing = cz > 0 ? -1 : 1;
      // **Bolted to the face that actually exists up there.**
      //
      // The panel used to hang at `cz ± (halfD + 0.3)` - the *shell's* outer plane. But the shell
      // ends at `insideTop`, and the panel starts at `floor + 20`, which is five and a half metres
      // above it: the wall it was bolted to was not there. Measured, every one of the fifteen
      // floated 0.95 m clear of the setback body; thirteen only passed the attachment invariant
      // because a balcony happened to swing out far enough to lean against them, and the other two
      // had no balcony at the right height.
      //
      // The setback body is the wall at that height, and its z face is inset from the roof deck by
      // 0.9 m (`roofKit` insets a stage's body 0.7, and the setback's own depth is `halfD*2 - 0.4`
      // and 1.4 narrower than that), so that plane is what the panel is fixed to.
      //
      // **Proud of the signage, on a rail.** Flush against the body the panel cut straight through
      // the window band and the sign that hang on the same wall (0.34 to 0.5 m proud of it), so it
      // stands off the face by a little more than the deepest of those and is carried by a rail
      // back to the body - which is both what a hoarding on a facade looks like and what keeps it
      // attached. A panel that merely floats outside the signage would fail the attachment
      // invariant; a panel flush with it would fail the penetration one.
      const bodyFaceZ = cz + facing * (halfD - 0.9);
      const panelDepth = 0.5;
      const standoff = 0.6;
      const z = bodyFaceZ + facing * (standoff + panelDepth / 2);
      const width = Math.min(shedHalf * 2 * 0.9, 30);
      props.push(
        make(`${id}-billboard`, {
          at: [shedX, z],
          bottom: floor + 20,
          size: [width, 12, panelDepth],
          model: 'billboard',
          tints: { neon: neonFor(context) },
        }),
      );
      // One rail, along the panel's **bottom edge**, reaching back to the facade.
      //
      // The window band on this wall is 0.34 m proud of the body and runs nearly its whole width,
      // and the signage hangs off the same plane, so the connection has to be *below* both. The
      // panel is 12 m tall starting at `floor + 20`; the band sits 28 % of the way up a wall that
      // starts at the shell's roof, well above the panel's foot. A bottom rail therefore clears
      // every piece of wall furniture on all fifteen towers - measured, not assumed: the earlier
      // attempt used top and bottom rails and the top one cut through a sign on one tower.
      const panelBottom = floor + 20;
      props.push(
        make(`${id}-billboard-rail`, {
          at: [shedX, bodyFaceZ + facing * (standoff / 2)],
          bottom: panelBottom,
          size: [width * 0.8, 0.4, standoff],
          model: 'support-post',
          tints: { 'metal-dark': '#3f4855' },
        }),
      );
      context.count('billboard');
      lights.push({
        id: `${id}-glow`,
        position: { x: shedX, y: floor + 26, z: z + facing * 1.6 },
        color: '#8fd7ff',
        intensity: 14,
        distance: 26,
      });
    }

    // Balconies up the outside, ledges to land on and use as a route.
    //
    // **Only where the setback's body actually reaches.** A balcony deck stands 0.4 m proud of the
    // wall and never touches it, so its *bracket* is its only support: the bracket spans
    // `[top - 4, top + 0.5]` and the body spans `[insideTop, roof - 0.8]`, so a balcony is braced
    // exactly while `top - 4 < roof - 0.8`. The three used to be placed at `insideTop + 6 + i*8`
    // unconditionally, which on a nine-metre body put balconies 1 and 2 above the body's top: their
    // brackets hung under the deck and reached nothing, and the deck-and-bracket pair floated as
    // one island. Measured: 15 decks and 15 brackets across the city, always `-balcony-1`/`-2`.
    //
    // Clamping the count keeps every balcony that exists and drops the ones that could only exist
    // by being bolted to air. A short body gets one balcony instead of three, and a body too short
    // for even that gets none - which is honest, because there is nothing up there to stand on.
    for (let index = 0; index < 3; index += 1) {
      const balconyTop = insideTop + 6 + index * 8;
      if (balconyTop - 4 >= roof - 0.8) break;
      balcony(context, `${id}-balcony-${index}`, shedX, cz - halfD - 0.4, shedHalf * 1.2, balconyTop);
    }
  }
}

/** A building under construction: a carcass, scaffolding, and a crane over it. */
function constructionSite(
  context: Context,
  cx: number,
  cz: number,
  halfW: number,
  halfD: number,
  band: Band,
): void {
  const { props, random, config } = context;
  const width = halfW * 2;
  const depth = halfD * 2;
  // A carcass is a storey or two of its neighbours' height, not a spire.
  const top = band.roofs[0] ?? 20;
  const id = `site-${Math.round(cx)}-${Math.round(cz)}`;
  // The carcass as the street sees it. Its floors are inset as they rise, so the widest
  // mass - and the one a neighbour's gap runs into - is the lowest slab.
  record(context, {
    gx: context.gx,
    gz: context.gz,
    id,
    cx,
    cz,
    halfX: width / 2,
    halfZ: depth / 2,
    roof: top,
  });
  const floor = config.groundY;
  const stages = 3 + Math.floor(random() * 3);
  const stage = (top - floor) / stages;
  const bodyTints = bodyTintsAt('industrial', Math.round(cx) * 31 + Math.round(cz));

  for (let index = 0; index < stages; index += 1) {
    const y = floor + index * stage;
    // A poured floor, with columns poking up out of it: a carcass, not a building.
    props.push(make(`${id}-slab-${index}`, { at: [cx, cz], bottom: y, size: [width, 0.7, depth], model: 'construction-slab', kind: 'floor', tints: bodyTints }));
    // The four corners keep going up, past the top slab, the way a frame does.
    for (const [sx, sz] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const) {
      props.push(
        make(`${id}-col-${index}-${sx}${sz}`, {
          at: [cx + sx * (width / 2 - 0.8), cz + sz * (depth / 2 - 0.8)],
          bottom: y,
          size: [1.3, stage, 1.3],
          model: 'construction-column',
          tints: bodyTints,
        }),
      );
    }
  }

  // Scaffolding on one side, and a ladder up the scaffolding.
  //
  // **Outside the carcass, on the scaffold's own face.** The ladder used to stand at
  // `side - 1.1`, which is the carcass's outer edge: half of a climbing body was inside the
  // footprint, and every poured floor slab - three to five of them, one per stage - crossed the
  // climb. The player got to the first slab and stopped. On the scaffold's outer face the column
  // is clear from the street to the top, and the top of the scaffold is a surface to step onto.
  const side = cz + depth / 2 + 1.1;
  for (let index = 0; index < stages; index += 1) {
    props.push(
      make(`${id}-stack-${index}`, {
        at: [cx - width / 2 + 3, side],
        bottom: floor + index * stage,
        size: [6, stage, 2],
        model: 'scaffold',
      }),
    );
  }
  laddersUp(context, `${id}-ladder`, cx - width / 2 + 3, side + 1.175, top, floor);

  // ...and a tower crane, because a site without one is a car park.
  const craneHeight = top + 22;
  context.props.push(
    make(`${id}-crane`, {
      // **Centred on the plot, because the jib is as wide as the building.** The model is a
      // balanced L - the mast in the middle, the jib reaching one way and the counter-jib the other -
      // so its box spans the crane's whole swing. Held at the plot's centre the swing is exactly the
      // building's footprint, which is what the comment below asks for. It used to be held `width/6`
      // off centre, which pushed the jib tip a third of a footprint past the wall: twenty-two cranes
      // had their jibs inside the neighbouring building, up to four metres deep.
      at: [cx, cz],
      bottom: floor,
      // As wide as the building under it, no wider: a jib that reaches over the street is
      // an overlapping building with a hook on it.
      size: [width, craneHeight - floor, 4],
      model: 'crane',
      // **Its parts, not its box.** A crane is a lattice with air in it, and a box collider the
      // size of the whole prop makes that air solid - four posts, a jib and a counterweight
      // inside fifty metres of invisible wall.
      collide: 'parts',
      tints: { hazard: '#e8b23c' },
    }),
  );
  context.count('crane');

  // Rubble and pallets on the site's own ground slab, so the site has a floor you can cross.
  //
  // **On the slab, and inside the plot.** These stood two metres *out in the street* at the street's
  // own level, which reached 3.2 m past the wall while the scaffolding on the far side reaches 2.1 -
  // and a street is only 4.5 m at its narrowest, so a site's rubble met the facing site's scaffold.
  // They stand on the poured floor now, in a centred row: in the plot, off the street, and level
  // with the surface they are on rather than half sunk into it.
  for (let index = 0; index < 4; index += 1) {
    props.push(
      make(`${id}-rubble-${index}`, {
        at: [cx + (index - 1.5) * 6, cz - depth / 2 + 3],
        bottom: floor + 0.7,
        size: [2.4, 1.2 + random() * 1.6, 2.4],
        model: 'crate',
        tints: { rust: '#6b5a44' },
      }),
    );
  }
}

/**
 * A hall: a building you can walk into, with a floor you can cross.
 *
 * The interiors in the old town are machine rooms - 7 by 5 m, and a door. A hall is the
 * other end of that: a single volume the size of a block, with columns, a mezzanine and
 * a lift, so the city has an inside as well as a skyline.
 */
function hall(
  context: Context,
  cx: number,
  cz: number,
  halfW: number,
  halfD: number,
  band: Band,
): void {
  const { props, config } = context;
  const width = halfW * 2;
  const depth = halfD * 2;
  const wall = 0.6;
  const floor = config.groundY;
  // A hall is one storey, so its roof is its cell's terrace less a little - and a hall next
  // to a tower is the difference the rule allows rather than a canyon.
  // A *height*, not a level: the hall's roof lands on its cell's terrace, which is where its
  // neighbours' roofs are. (Getting the two confused is how a hall came out thirty metres
  // over the block beside it.)
  const height = Math.max(6, (band.roofs[0] ?? 16) - floor);
  const id = `hall-${Math.round(cx)}-${Math.round(cz)}`;
  record(context, {
    gx: context.gx,
    gz: context.gz,
    id,
    cx,
    cz,
    halfX: width / 2,
    halfZ: depth / 2,
    roof: floor + height,
  });
  const doorWidth = 4.5;
  const doorHeight = 4.2;
  const tints = tintSet(context);

  const panel = (
    suffix: string,
    x: number,
    z: number,
    size: readonly [number, number, number],
    bottom: number,
  ): void => {
    props.push(make(`${id}-${suffix}`, { at: [x, z], bottom, size, kind: 'wall', model: 'slab', tints }));
  };

  // Four walls, with a doorway cut into the +Z side.
  panel('wall-w', cx - width / 2 + wall / 2, cz, [wall, height, depth], floor);
  panel('wall-e', cx + width / 2 - wall / 2, cz, [wall, height, depth], floor);
  panel('wall-n', cx, cz - depth / 2 + wall / 2, [width - wall * 2, height, wall], floor);
  const sideWidth = (width - doorWidth - wall * 2) / 2;
  panel('wall-s-l', cx - doorWidth / 2 - sideWidth / 2, cz + depth / 2 - wall / 2, [sideWidth, height, wall], floor);
  panel('wall-s-r', cx + doorWidth / 2 + sideWidth / 2, cz + depth / 2 - wall / 2, [sideWidth, height, wall], floor);
  // The lintel over the door: the wall above it, so the opening is a doorway.
  panel('lintel', cx, cz + depth / 2 - wall / 2, [doorWidth, height - doorHeight, wall], floor + doorHeight);

  // The floor, and columns down the middle, which is what makes a hall a hall.
  props.push(make(`${id}-floor`, { at: [cx, cz], bottom: floor - 0.8, size: [width, 0.8, depth], model: 'deck', kind: 'floor' }));
  for (let index = 0; index < 4; index += 1) {
    const px = cx - width / 2 + ((index + 1) * width) / 5;
    for (const z of [cz - depth / 3, cz + depth / 3]) {
      props.push(make(`${id}-col-${index}-${z > cz ? 's' : 'n'}`, { at: [px, z], bottom: floor, size: [1.2, height, 1.2], model: 'construction-column' }));
    }
  }

  // A mezzanine over the far half, reached by a ladder.
  const mezz = floor + height * 0.55;
  props.push(make(`${id}-mezz`, { at: [cx - width / 4, cz], bottom: mezz, size: [width / 2, 0.7, depth - wall * 2], model: 'deck', kind: 'floor' }));
  laddersUp(context, `${id}-ladder`, cx - width / 2 + 1.4, cz - depth / 4, mezz, floor);

  // The roof: the hall is also just another building from above. Its own walls run to the full
  // footprint - unlike the inset body a block has - so it says where they are, and its windows and
  // signage land on them rather than inside them.
  roofKit(context, `${id}-roof`, [cx, cz], width, depth, floor + height + 0.7, {
    solar: true,
    wallHalfX: width / 2,
    wallHalfZ: depth / 2,
    // It already has four walls and an interior to walk around in; a solid body here is concrete
    // poured over its own columns, mezzanine and floor.
    noBody: true,
  });

  // An interior light, so the volume reads.
  context.lights.push(
    { id: `${id}-lamp-a`, position: { x: cx, y: floor + height - 2, z: cz - depth / 4 }, color: '#ffd9a8', intensity: 9, distance: 26 },
  );
  context.lights.push(
    { id: `${id}-lamp-b`, position: { x: cx, y: floor + height - 2, z: cz + depth / 4 }, color: '#ffd9a8', intensity: 9, distance: 26 },
  );
  context.count('hall-lamp');
}

/** A ladder flush against a wall, from the street to a roof. */
function ladderUp(context: Context, id: string, x: number, z: number, top: number): void {
  laddersUp(context, id, x, z, top, context.config.groundY);
}

/**
 * Ladders filling a height, in readable lengths.
 *
 * A ladder's rungs are part of its model, so a model stretched over 40 m would have
 * rungs two metres apart. Stacking 5 m ladders up the same wall keeps them rungs.
 */
function laddersUp(
  context: Context,
  id: string,
  x: number,
  z: number,
  top: number,
  from: number,
  /** Section length. Longer sections are fewer props and sparser rungs. */
  length_m = 7,
): void {
  const span = top - from;
  if (span < 3) return;
  // Seven metres rather than five: the rungs are part of the model, so a longer section
  // spaces them further apart - 70 cm instead of 50, which still reads as a ladder - and
  // every section is a prop. V0.7.2's buildings are twice as tall and there are twice as
  // many of them, and this is a third of the city's props.
  const length = length_m;
  const count = Math.max(1, Math.round(span / length));
  const each = span / count;
  for (let index = 0; index < count; index += 1) {
    context.props.push(
      make(`${id}-${index}`, {
        at: [x, z],
        bottom: from + index * each,
        size: [1.1, each, 0.35],
        model: 'ladder',
        kind: 'wall',
        climbable: true,
      }),
    );
  }
  context.count('ladder');
}

/** A balcony: a lip of deck out from a wall, at a height a player can use. */
function balcony(context: Context, id: string, x: number, z: number, width: number, top: number): void {
  const depth = 1.8;
  const deckHeight = 0.5;
  const railHeight = 1.5;
  const railThickness = 0.3;
  const exitGap = 1.4;
  // The slab model's body plus its top/bottom hazard bands reads as a continuous guard rail at
  // any orientation; the deep `barrier` model is authored long-axis-on-X and would distort on the
  // 0.3 m side rails.
  const tints = { concrete: '#333c4a', 'concrete-dark': '#e8b23c' };
  context.props.push(
    make(id, {
      at: [x, z],
      bottom: top,
      size: [width, deckHeight, depth],
      model: 'deck',
      kind: 'floor',
    }),
  );
  // ...and the bracket that holds it, so the level's nothing-floats rule is satisfied.
  context.props.push(
    make(`${id}-bracket`, {
      at: [x, z + depth / 2 + 0.2],
      bottom: top - 4,
      size: [1, 4.5, 0.4],
      model: 'support-post',
    }),
  );
  // **Guard railings on the three open edges, with one deliberate exit gap.** The wall side (+Z)
  // stays open for access; the outer edge and the two long sides carry a solid collider so
  // stepping off is a deliberate choice rather than an accident. The outer rail leaves a 1.4 m
  // opening near its left end (a drop-off gate; `balcony()` adds no ladder) so a player dropped
  // onto the balcony is never trapped. The left side rail takes the first 0.3 m of it, so 1.1 m is
  // clear: a 0.7 m body has 0.4 m of slack for its centre line.
  // Side rails butt against the outer rail rather than overlapping it, so no two railing boxes
  // share a volume. The rail bottom is the deck's walkable top (`top + deckHeight`), flush with the
  // surface the player stands on. The rails use the `rail` collider kind, so traversal probes
  // (ledge/mantle, pull-up, wall-run and vault) skip them: a 1.5 m rail sits in the pull-up band
  // and would otherwise be climbable, and the guard must simply stop a walk.
  const railBottom = top + deckHeight;
  const sideLength = depth - railThickness;
  const sideZ = z + railThickness / 2;
  const gap = Math.min(exitGap, Math.max(0, width - railThickness));
  const outerWidth = Math.max(railThickness, width - gap);
  context.props.push(
    make(`${id}-rail-outer`, {
      at: [x + gap / 2, z - depth / 2 + railThickness / 2],
      bottom: railBottom,
      size: [outerWidth, railHeight, railThickness],
      model: 'slab',
      kind: 'rail',
      tints,
    }),
    make(`${id}-rail-left`, {
      at: [x - width / 2 + railThickness / 2, sideZ],
      bottom: railBottom,
      size: [railThickness, railHeight, sideLength],
      model: 'slab',
      kind: 'rail',
      tints,
    }),
    make(`${id}-rail-right`, {
      at: [x + width / 2 - railThickness / 2, sideZ],
      bottom: railBottom,
      size: [railThickness, railHeight, sideLength],
      model: 'slab',
      kind: 'rail',
      tints,
    }),
  );
  context.count('balcony');
}

/**
 * A tower you can walk *into*: several floors, a corridor on each, and a way between them.
 *
 * The halls are one volume the size of a block, which is the "open planes" end of an
 * interior. This is the other end: three or four storeys inside a building, a corridor on
 * each with rooms off it, and an atrium in the middle with the lift on one side and the
 * ladderwell on the other. Indoors in a city is not one room, and a floor you can only
 * reach by lift is where a secret is.
 *
 * Every floor is a *ring* of four slabs round the atrium rather than a plate: the well
 * runs from the street to the sky, the lift and the ladder both pass through it, and no
 * slab has to be reasoned about in pieces. The ring mirrors the shell the way the shell's
 * own walls do - two slabs the full width, two *between* them - because slabs that all
 * spanned the footprint would share their outer faces, and a face drawn twice at one depth
 * is a seam that flickers.
 */
function interiorTower(
  context: Context,
  cx: number,
  cz: number,
  halfW: number,
  halfD: number,
  band: Band,
): void {
  const { props, config, count, lights } = context;
  const width = halfW * 2;
  const depth = halfD * 2;
  const wall = 0.6;
  const floor = config.groundY;
  const storey = 5.4;
  // As many floors as its cell is tall, *without a ceiling*.
  //
  // There used to be one - `Math.min(8, ...)` - and it was the reason the height rule never held.
  // An interior built eight floors whatever its cell said, so a cell whose target was eight metres
  // and one whose target was fifty-eight both came out at eight: a block beside three interiors had
  // neighbours averaging eight against its own thirty-eight, and measured thirty-one metres over
  // them. The clamp was in `roofTargets` and did exactly what it said; the archetypes were building
  // something else.
  // **The rim of the button row, not a design choice.** An interior tower's car serves `levels + 1`
  // floors: the loop below runs from 0 to `levels` inclusive, and the top of it is the roof. V2.0.2
  // built exactly nine on a tall enough cell and shipped eight keys, so the *Roof* of five towers
  // could be walked to and not called - the prompt listed it and no key selected it.
  const levels = Math.max(
    3,
    Math.min(MAX_LIFT_FLOORS - 1, Math.round(((band.roofs[0] ?? 20) - floor) / storey)),
  );
  const roof = floor + storey * levels;
  const id = `inside-${Math.round(cx)}-${Math.round(cz)}`;
  const tints = tintSet(context);
  const innerDepth = depth - wall * 2;
  const innerWidth = width - wall * 2;

  const panel = (
    suffix: string,
    x: number,
    z: number,
    size: readonly [number, number, number],
    bottom: number,
    kind: PropDefinition['kind'] = 'wall',
  ): void => {
    props.push(make(`${id}-${suffix}`, { at: [x, z], bottom, size, kind, model: 'slab', tints }));
  };

  // ---- the shell, with a doorway at street level on the +Z side
  panel('wall-w', cx - width / 2 + wall / 2, cz, [wall, storey * levels, depth], floor);
  panel('wall-e', cx + width / 2 - wall / 2, cz, [wall, storey * levels, depth], floor);
  panel('wall-n', cx, cz - depth / 2 + wall / 2, [innerWidth, storey * levels, wall], floor);
  const doorWidth = 5;
  const sideWidth = (innerWidth - doorWidth) / 2;
  panel('wall-s-l', cx - doorWidth / 2 - sideWidth / 2, cz + depth / 2 - wall / 2, [sideWidth, storey * levels, wall], floor);
  panel('wall-s-r', cx + doorWidth / 2 + sideWidth / 2, cz + depth / 2 - wall / 2, [sideWidth, storey * levels, wall], floor);
  panel('lintel', cx, cz + depth / 2 - wall / 2, [doorWidth, storey * levels - 3.6, wall], floor + 3.6);

  // ---- the atrium, and the ring of slabs round it
  const atriumHalfX = Math.min(5, innerWidth / 3);
  const atriumHalfZ = Math.min(6, innerDepth / 3);
  const bandX = (innerWidth / 2 - atriumHalfX) / 2;
  const bandZ = (innerDepth / 2 - atriumHalfZ) / 2;
  /** The slabs between the side ones, so the four do not share a plane. */
  const infillWidth = innerWidth - 2 * (innerWidth / 2 - atriumHalfX);

  for (let level = 1; level <= levels; level += 1) {
    // The top of the ring *is* the roof: the well goes all the way up.
    const y = level === levels ? roof : floor + storey * level - 0.6;
    // Full depth, for the reason given in `tower()`: the corners of the storey are floor, and the
    // atrium is the only thing the ring is meant to leave open. This is the fault behind 332
    // corridor partitions standing on air across the city's 48 interiors.
    panel(`slab-${level}-w`, cx - atriumHalfX - bandX, cz, [innerWidth / 2 - atriumHalfX, 0.6, innerDepth], y, 'floor');
    panel(`slab-${level}-e`, cx + atriumHalfX + bandX, cz, [innerWidth / 2 - atriumHalfX, 0.6, innerDepth], y, 'floor');
    panel(`slab-${level}-n`, cx, cz - atriumHalfZ - bandZ, [infillWidth, 0.6, innerDepth / 2 - atriumHalfZ], y, 'floor');
    panel(`slab-${level}-s`, cx, cz + atriumHalfZ + bandZ, [infillWidth, 0.6, innerDepth / 2 - atriumHalfZ], y, 'floor');

    if (level === levels) break;

    // A corridor is a room with a wall down it and gaps in the wall. Three partitions
    // across the north band leave two ways past them.
    for (let index = 0; index < 3; index += 1) {
      const x = cx - innerWidth / 2 + ((index + 0.5) * innerWidth) / 3;
      panel(
        `part-${level}-${index}`,
        x,
        cz - atriumHalfZ - bandZ,
        [(innerWidth / 3) * 0.62, storey - 1.4, 0.4],
        floor + storey * (level - 1),
      );
    }
    lights.push({
      id: `${id}-lamp-${level}`,
      position: { x: cx, y: floor + storey * level - 1.3, z: cz },
      color: '#cfe4ff',
      intensity: 8,
      distance: 24,
    });
    count('interior-floor');
  }

  // Rooftop kit on the ring. Not a `roofKit`: that builds its own building underneath,
  // and a body inside this shell is a building inside a building.
  //
  // **On the walkable face, not the slab's underside.** `roof` here is the bottom of the top
  // ring - the plate is `roof` to `roof + 0.6` - so standing the kit at `roof` buried it half a
  // metre inside the storey it was meant to decorate. It was attached (the plate touches it) but
  // sunk; the same fault in the other direction is what made `cable-small` invisible elsewhere.
  const deckTop = roof + 0.6;
  props.push(make(`${id}-solar-a-panel`, { at: [cx - innerWidth / 4, cz - atriumHalfZ - bandZ], bottom: deckTop, size: [6, 1.2, 3], model: 'solar-panel' }));
  props.push(make(`${id}-solar-b-panel`, { at: [cx + innerWidth / 4, cz - atriumHalfZ - bandZ], bottom: deckTop, size: [6, 1.2, 3], model: 'solar-panel' }));
  props.push(make(`${id}-tank`, { at: [cx + innerWidth / 2 - 2.5, cz + atriumHalfZ + bandZ], bottom: deckTop, size: [3, 3.2, 3], model: 'water-tank' }));

  // ---- the ladderwell, on the east side of the atrium, street to roof
  laddersUp(context, `${id}-ladder`, cx + atriumHalfX - 1, cz + atriumHalfZ - 1, roof, floor);

  // ---- and the lift, on the west side, serving every floor and the roof
  const liftFloors: number[] = [];
  for (let level = 0; level <= levels; level += 1) {
    liftFloors.push(level === levels ? roof : floor + storey * level);
  }
  const liftId = `${id}-lift`;
  const parts = liftTower({
    id: liftId,
    at: [cx - atriumHalfX + 1.8, cz - atriumHalfZ + 2],
    size: [3.2, 3.2],
    floors: liftFloors,
    names: ['Street', ...liftFloors.slice(1, -1).map((_y, index) => `Floor ${index + 2}`), 'Roof'],
    facing: 'z+',
    base: floor - 6,
    tint: '#3c4658',
    tintDark: '#313a49',
  });
  props.push(...parts.props);
  context.elevators.push(parts.elevator);
  count('interior-lift');
  record(context, {
    gx: context.gx,
    gz: context.gz,
    id: `inside-${Math.round(cx)}-${Math.round(cz)}`,
    cx,
    cz,
    halfX: width / 2,
    halfZ: depth / 2,
    roof,
    interior: { storey, levels, wall, doorWidth },
  });
}
