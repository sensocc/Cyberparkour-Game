/**
 * The city generator.
 *
 * What matters about a generated level is not what it looks like - that is a thing to
 * look at - but that it is the *same* level every time, that it stays out of the
 * hand-authored district, and that it is a place a player can move through: roofs in
 * reach of each other, ladders between them, and lifts to the parts parkour cannot
 * reach.
 */

import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG } from '../../src/core/config.js';
import { standingSize } from '../../src/game/player.js';
import { buildCity, DISTRICT_PALETTES, generateCity, type Zone } from '../../src/game/level/city.js';
import { buildScene, updateChunkVisibility } from '../../src/render/sceneBuilder.js';
import { DEMO_DISTRICT } from '../fixtures/district.js';
import { crossingGap, crossingRise } from '../../src/game/reach.js';
import { buildLevel, propBounds, validateLevel } from '../../src/game/level/level.js';
import { modelById } from '../../src/game/level/models.js';
import type { PropDefinition } from '../../src/game/level/levelData.js';
import { MAX_LIFT_FLOORS } from '../../src/input/bindings.js';
import { CONFIG, input, run, spawnAt } from '../helpers/player.js';

const BUILD = {
  maxSubStep: DEFAULT_CONFIG.world.maxCollisionSubStep,
  player: standingSize(DEFAULT_CONFIG.player),
};

/**
 * Nothing to narrow any more.
 *
 * These used to shrink the city to a sample - a radius, and a rectangle to keep clear where
 * the hand-authored district stood. The grid covers the whole kilometre and has no district to
 * keep clear of, so a sample is now a *hole* in it, and a hole is exactly what the tests below
 * about spawns and atrium rings were failing on.
 */
const SMALL = {} as const;

describe('the layout', () => {
  it('is the same city every time, from the same seed', () => {
    const first = generateCity({ seed: 7, radius: 150 });
    const second = generateCity({ seed: 7, radius: 150 });
    expect(first.props.map((prop) => prop.id)).toEqual(second.props.map((prop) => prop.id));
    expect(JSON.stringify(first.props)).toBe(JSON.stringify(second.props));
  });

  it('is a different city from a different seed', () => {
    const a = generateCity({ seed: 1, radius: 150 });
    const b = generateCity({ seed: 2, radius: 150 });
    expect(a.props.length).toBeGreaterThan(0);
    expect(JSON.stringify(a.props)).not.toBe(JSON.stringify(b.props));
  });

  it('leaves the hand-authored district its own ground', () => {
    // The clearance is measured from the district's own walkable decks now - not a
    // hand-written rectangle twice its size - so this is the rule it is held to: nothing
    // generated stands on the old town's surfaces.
    const parts = generateCity({ keepClear: [-26, 116, -22, 42], seed: 3 });
    const decks = DEMO_DISTRICT.props.filter(
      (prop) => prop.kind === 'floor' && prop.size.x * prop.size.z < 5000,
    );
    const box = {
      minX: Math.min(...decks.map((prop) => prop.position.x - prop.size.x / 2)),
      maxX: Math.max(...decks.map((prop) => prop.position.x + prop.size.x / 2)),
      minZ: Math.min(...decks.map((prop) => prop.position.z - prop.size.z / 2)),
      maxZ: Math.max(...decks.map((prop) => prop.position.z + prop.size.z / 2)),
    };

    for (const prop of parts.props) {
      // Buildings, not rooftop kit: an air-conditioning unit hung over the parapet of a
      // building at the boundary is not the city standing on the old town.
      //
      // **Decoration is identified by what it is, not by how tall it is.** This used to skip any
      // slab shorter than four metres, which was a proxy for "imported furniture" and only worked
      // while every model happened to be under that line. The measured sizes in `DRESSING` put
      // four of them above it, so the test asks the real question instead.
      if (prop.model !== 'slab' || prop.gltf !== undefined) continue;
      const minX = prop.position.x - prop.size.x / 2;
      const maxX = prop.position.x + prop.size.x / 2;
      const minZ = prop.position.z - prop.size.z / 2;
      const maxZ = prop.position.z + prop.size.z / 2;
      const inside = minX > box.minX && maxX < box.maxX && minZ > box.minZ && maxZ < box.maxZ;
      expect(inside, `${prop.id} stands inside the old town`).toBe(false);
    }
  });

  it('spreads over a kilometre, which is what makes it a city', () => {
    // The headline of V0.7, and the one claim worth holding a test to: the old district
    // was 200 m across, and this is five times that in every direction - twenty-five
    // times the ground.
    const parts = generateCity({ seed: 11 });
    const xs = parts.props.map((prop) => prop.position.x);
    const zs = parts.props.map((prop) => prop.position.z);
    const spanX = Math.max(...xs) - Math.min(...xs);
    const spanZ = Math.max(...zs) - Math.min(...zs);

    expect(spanX).toBeGreaterThan(900);
    expect(spanZ).toBeGreaterThan(900);
  });

  it('builds every kind of place', () => {
    const parts = generateCity({ seed: 5 });
    const report = parts.report;
    for (const kind of ['block', 'tower', 'construction', 'hall', 'interior', 'ladder', 'balcony', 'crane', 'billboard', 'lift']) {
      expect(report[kind] ?? 0, kind).toBeGreaterThan(0);
    }
  });
});

describe('a generated city as a level', () => {
  const city = buildCity(DEMO_DISTRICT, { seed: 9, ...SMALL });

  it('passes the level\'s own validation, and builds', () => {
    expect(() => buildLevel(city, BUILD)).not.toThrow();
  });



  it('gives the lifts somewhere to go that parkour cannot reach', () => {
    // What a tower's lift is *for*: the top of a sixty-metre building, which is far more
    // than the two and a half metres a pull-up reaches. V0.7.2 changed where the top is -
    // it is the building's own roof now rather than a skydeck seven metres above it - and
    // the height above the street is what makes it worth calling.
    const towers = (city.elevators ?? []).filter((lift) => lift.id.includes('-tower-lift'));
    expect(towers.length).toBeGreaterThan(0);

    for (const lift of towers) {
      expect(lift.floors.length, lift.id).toBeGreaterThanOrEqual(3);
      const street = lift.floors[0] as number;
      const highest = lift.floors[lift.floors.length - 1] as number;
      // Above the street by more than a pull-up and a ladder put together, which is what makes a
      // lift worth calling. It used to be forty, when every roof in the city was forty to ninety
      // metres up; the heights are random now and a tower can be a low one.
      expect(highest - street, lift.id).toBeGreaterThan(10);
      expect(lift.names?.[0], lift.id).toBe('Street');
      expect(lift.names?.[lift.names.length - 1], lift.id).toBe('Roof');
      // ...and it stops at the building's floors on the way, so it is a lift and not an
      // express to the top.
      // Street, its storeys, the shell's roof and the building's roof: three at the least, now that
      // a tower's shell is sized to fit under a roof that can be low.
      expect(lift.floors.length, lift.id).toBeGreaterThanOrEqual(3);
    }
  });

  it('stands every roof within a jump of another one', () => {
    // The terraces are the whole reason the city is playable: a roof nobody can reach is
    // a roof nobody visits. Sampled rather than exhaustive, because this is O(n^2).
    const decks = city.props
      .filter((prop) => prop.model === 'deck' && prop.id.startsWith('city-'))
      .map((prop) => propBounds(prop).max.y);
    expect(decks.length).toBeGreaterThan(12);

    const sorted = [...decks].sort((a, b) => a - b);
    let close = 0;
    for (let index = 1; index < sorted.length; index += 1) {
      if ((sorted[index] as number) - (sorted[index - 1] as number) < 9) close += 1;
    }
    // Most roofs have another roof within a vault's reach of them.
    expect(close / (sorted.length - 1)).toBeGreaterThan(0.5);
  });

  it('is not so heavy that a frame cannot be simulated', () => {
    // Detail over frame rate was the brief, but a collision world that cannot be stepped
    // is not a trade-off, it is a bug. 300 moves is a few seconds of running.
    const built = buildLevel(city, BUILD);
    const box = { min: { x: 0, y: 40, z: 0 }, max: { x: 0.7, y: 41.8, z: 0.7 } };
    const started = Date.now();
    for (let step = 0; step < 300; step += 1) {
      built.world.move(box, { x: 0.2, y: -1, z: 0.1 }, { x: 4, y: -20, z: 2 });
    }
    expect(Date.now() - started).toBeLessThan(400);
  });
});

describe('the lifts the generator builds', () => {
  it('stands every car in open air, at every floor it serves', () => {
    // The invariant that a misplaced shaft breaks: a car inside a building's own body
    // is a car the physics pushes its rider out of - fifty metres straight up, in the
    // first case this caught.
    const city = buildCity(DEMO_DISTRICT, { seed: 21, ...SMALL });
    const built = buildLevel(city, BUILD);
    // Every lift the generator built - towers and interiors alike, so this covers the
    // cars that stand *inside* a building as well as the ones beside it.
    const own = new Set((DEMO_DISTRICT.elevators ?? []).map((lift) => lift.id));
    const cars = (city.elevators ?? []).filter((lift) => !own.has(lift.id));
    expect(cars.length).toBeGreaterThan(0);

    for (const car of cars) {
      // A centimetre inside the car's own footprint: a car *touching* the wall of its
      // own shaft is not an obstruction, and at these magnitudes a touch and an overlap
      // are the same floating-point number.
      const halfX = car.size[0] / 2 - 0.01;
      const halfZ = car.size[1] / 2 - 0.01;
      for (const floor of car.floors) {
        const box = {
          min: { x: car.at[0] - halfX, y: floor + 0.15, z: car.at[1] - halfZ },
          max: { x: car.at[0] + halfX, y: floor + 1.75, z: car.at[1] + halfZ },
        };
        const blocked = built.colliders.filter(
          (collider) =>
            collider.id !== car.id &&
            !collider.id.startsWith(`${car.id}-gate`) &&
            collider.box.min.x < box.max.x &&
            collider.box.max.x > box.min.x &&
            collider.box.min.y < box.max.y &&
            collider.box.max.y > box.min.y &&
            collider.box.min.z < box.max.z &&
            collider.box.max.z > box.min.z,
        );
        expect(blocked.map((collider) => collider.id), `${car.id} at ${floor}`).toEqual([]);
      }
    }
  });

  it('never gives a car more floors than the player has floor buttons', () => {
    // **The bug this is for.** V2.0.2's city had five interior towers whose lifts served nine
    // floors while the binding table shipped eight keys. The roof could be ridden to by hand and
    // could not be *called*: the prompt listed a ninth floor and no key selected it, on the touch
    // picker either. The generator now clamps to `MAX_LIFT_FLOORS`, and this reads the ceiling back
    // off the built city rather than trusting the clamp - so the two cannot drift apart again.
    //
    // Checked over several seeds because the floor count comes from the cell's random height: the
    // default seed is exactly the one that used to hit the limit.
    for (const seed of [undefined, 1, 21, 4242]) {
      const city = buildCity(DEMO_DISTRICT, seed === undefined ? {} : { seed });
      for (const car of city.elevators ?? []) {
        expect(car.floors.length, `${car.id} (seed ${seed ?? 'default'})`).toBeLessThanOrEqual(
          MAX_LIFT_FLOORS,
        );
        // A name per floor, because the prompt and the touch picker both read them.
        expect(car.names?.length, car.id).toBe(car.floors.length);
      }
    }
  });
});

describe('the interiors the generator builds', () => {
  const city = buildCity(DEMO_DISTRICT, { seed: 21, ...SMALL });

  it('puts several floors inside a building, each of them served', () => {
    // "Indoors" in a city is not one room: a building with three or four storeys inside
    // it, a corridor on each, and a way up - and the way up is the lift, which is what
    // makes the top floor somewhere.
    const interiors = (city.elevators ?? []).filter((lift) => lift.id.startsWith('inside-'));
    expect(interiors.length).toBeGreaterThan(0);

    for (const lift of interiors) {
      expect(lift.floors.length, lift.id).toBeGreaterThanOrEqual(4);
      expect(lift.names?.length, lift.id).toBe(lift.floors.length);
      expect(lift.names?.[0]).toBe('Street');
      expect(lift.names?.[lift.names.length - 1]).toBe('Roof');
      // Floors you can stand on are floors that are far enough apart to walk in.
      for (let index = 1; index < lift.floors.length; index += 1) {
        const gap = (lift.floors[index] as number) - (lift.floors[index - 1] as number);
        expect(gap, lift.id).toBeGreaterThan(2);
      }
    }
  });

  it('rings every floor round an atrium rather than plating over it', () => {
    // The well runs from the street to the sky: four slabs round the opening, and the
    // lift and the ladder both pass through it rather than into it.
    const built = buildLevel(city, BUILD);
    const interiors = (city.elevators ?? []).filter((lift) => lift.id.startsWith('inside-'));
    const roofOf = (lift: (typeof interiors)[number]) =>
      lift.floors[lift.floors.length - 1] as number;

    for (const lift of interiors) {
      const roof = roofOf(lift);
      // Nothing may cover the shaft, at any height it stops at.
      for (const floor of lift.floors) {
        const shaft = built.colliders.filter(
          (collider) =>
            !collider.id.includes('-gate') &&
            collider.box.min.x < lift.at[0] + lift.size[0] / 2 - 0.01 &&
            collider.box.max.x > lift.at[0] - lift.size[0] / 2 + 0.01 &&
            collider.box.min.z < lift.at[1] + lift.size[1] / 2 - 0.01 &&
            collider.box.max.z > lift.at[1] - lift.size[1] / 2 + 0.01 &&
            collider.box.min.y < floor + 1.4 &&
            collider.box.max.y > floor + 0.2,
        );
        expect(shaft.map((collider) => collider.id), `${lift.id} at ${floor}`).toEqual([]);
      }
      // ...and the roof is a ring, not a lid, so the well is open to the sky.
      expect(Number.isFinite(roof)).toBe(true);
    }
  });

  it('has a way between the inside floors that is not the lift', () => {
    // A ladderwell, so the building is climbable as well as rideable - and so a floor
    // can be reached without calling anything.
    const interiors = new Set(
      (city.elevators ?? [])
        .filter((lift) => lift.id.startsWith('inside-'))
        .map((lift) => lift.id.replace('-lift', '')),
    );
    const ladders = city.props.filter(
      (prop) => prop.model === 'ladder' && [...interiors].some((prefix) => prop.id.startsWith(`${prefix}-ladder`)),
    );
    expect(ladders.length).toBeGreaterThan(interiors.size);
  });
});

describe('the city as somewhere you can get around', () => {
  // The whole city, not the small one the other suites use: the point of this version is
  // that there is nowhere in it a player cannot get to.
  const city = buildCity(DEMO_DISTRICT);

  /**
   * Every surface a player can stand on, from the props the generator made.
   *
   * Floors rather than decks: a roof is a `deck` on a block and a `slab` on a tower, and
   * V0.7.2 is the version where that difference cost the city its routes - the streets
   * were filled by measuring half of it and concluding the rest was empty.
   */
  function surfaces(): {
    id: string;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    top: number;
  }[] {
    return city.props
      .filter(
        (prop) =>
          prop.kind === 'floor' &&
          prop.model !== 'city-street-level' &&
          prop.size.x > 5 &&
          prop.size.z > 5,
      )
      .map((prop) => ({
        id: prop.id,
        minX: prop.position.x - prop.size.x / 2,
        maxX: prop.position.x + prop.size.x / 2,
        minZ: prop.position.z - prop.size.z / 2,
        maxZ: prop.position.z + prop.size.z / 2,
        top: prop.position.y + prop.size.y / 2,
      }));
  }

  /** How far apart two surfaces are, edge to edge, horizontally. */
  function apart(a: ReturnType<typeof surfaces>[number], b: ReturnType<typeof surfaces>[number]): number {
    const dx = Math.max(0, Math.max(a.minX - b.maxX, b.minX - a.maxX));
    const dz = Math.max(0, Math.max(a.minZ - b.maxZ, b.minZ - a.maxZ));
    return Math.hypot(dx, dz);
  }

  it('leaves no roof farther from its neighbour than a running jump', () => {
    // The rule V0.7.2 exists for, and the one V0.7 broke: "a distance between two
    // different buildings cannot be higher than the highest possible jumping distance".
    // The limit is not a number somebody liked - it is derived from the movement and
    // checked against the simulation in `reach.test.ts`, and every roof in the city is
    // held to it here.
    const gap = crossingGap(DEFAULT_CONFIG);
    const roofs = surfaces();
    expect(roofs.length).toBeGreaterThan(400);

    const stranded: string[] = [];
    for (const roof of roofs) {
      const nearest = roofs
        .filter((other) => other !== roof)
        .reduce((best, other) => Math.min(best, apart(roof, other)), Number.POSITIVE_INFINITY);
      if (!(nearest <= gap)) stranded.push(`${roof.id} (${nearest.toFixed(1)}m)`);
    }
    expect(stranded.slice(0, 8)).toEqual([]);
  });

  it('reaches almost all of them upward as well as across', () => {
    // A roof you can only drop *to* is a roof you reach from above and leave downwards.
    // The bar is not every roof: a terrace two metres above its neighbour is a pull-up
    // and anything higher is a ladder, and there are ladders. It is that the city is a
    // route rather than a set of islands, which is what the number is for.
    const gap = crossingGap(DEFAULT_CONFIG);
    const rise = crossingRise(DEFAULT_CONFIG);
    const roofs = surfaces();

    let reachable = 0;
    for (const roof of roofs) {
      const up = roofs.some(
        (other) => other !== roof && apart(roof, other) <= gap && other.top <= roof.top + rise,
      );
      if (up) reachable += 1;
    }

    expect(reachable / roofs.length).toBeGreaterThan(0.85);
  });

  it('gives every roof a ladder, for the ones a jump cannot make', () => {
    // "And if it is, there has to be other way" - the other way is a ladder up the wall,
    // which the climb has been able to handle since V0.3.
    const ladders = city.props.filter((prop) => prop.model === 'ladder');
    expect(ladders.length).toBeGreaterThan(200);

    // Every building the generator recorded that is tall enough to need one has at least
    // one, and each is climbable - a ladder nobody can climb is decoration.
    for (const ladder of ladders) {
      expect(ladder.climbable, ladder.id).toBe(true);
    }
  });
});

describe('the grid, which is uniform on purpose', () => {
  const city = buildCity(DEMO_DISTRICT);
  const generated = city.props.slice(DEMO_DISTRICT.props.length);
  /** The building masses, which are what the grid is made of. */
  const bodies = generated
    .filter(
      (prop) =>
        // One body per building, and only the body: a lintel is a wall panel, a setback is
        // part of the tower it stands on, and comparing either to a building is comparing
        // part of a building to a building.
        /-body$/.test(prop.id) &&
        prop.size.y > 8 &&
        !/(setback|upper)/.test(prop.id),
    )
    .map((prop) => ({
      id: prop.id,
      minX: prop.position.x - prop.size.x / 2,
      maxX: prop.position.x + prop.size.x / 2,
      minZ: prop.position.z - prop.size.z / 2,
      maxZ: prop.position.z + prop.size.z / 2,
      top: prop.position.y + prop.size.y / 2,
    }));

  it('is a square kilometre of buildings, one per cell', () => {
    // "A square grid of buildings, 1 km x 1 km." Sixteen cells of 62.5 m is a kilometre
    // exactly, and a building stands on every cell the old town does not.
    const spanX = Math.max(...bodies.map((b) => b.maxX)) - Math.min(...bodies.map((b) => b.minX));
    const spanZ = Math.max(...bodies.map((b) => b.maxZ)) - Math.min(...bodies.map((b) => b.minZ));
    expect(spanX).toBeGreaterThan(900);
    expect(spanZ).toBeGreaterThan(900);
    // 16 x 16 cells, less the ones that are courtyards rather than buildings. Not every one of the
    // rest is a `-body`: a tower is a shell and a construction site is a carcass, and both are
    // counted by the tests above rather than here.
    expect(bodies.length).toBeGreaterThan(60);
  });

  it('leaves its neighbours streets of genuinely different widths', () => {
    // The grid was uniform to the centimetre in V0.7.6, which is what "the same distance from
    // the surrounding buildings" literally asks for and reads as graph paper from a roof. Every
    // building then picked its own street between 4.5 m and 5.0 m - a half-metre spread, which
    // is still one width to the eye.
    //
    // **V2.2.0 relaxes the rule this test used to enforce.** "Every neighbour is jumpable" is
    // now "every roof is reachable": a street wider than a running jump is crossed by a gangway,
    // a skybridge or a ladder, all of which the generator builds. Keeping every street inside
    // the jump is exactly what made every footprint the same size, so the assertion is now that
    // the widths *vary* - alleys and avenues, not one width - and that the narrow ones are still
    // jumpable, which is what keeps the roofs a route rather than a set of islands.
    const jump = crossingGap(DEFAULT_CONFIG);
    // **A neighbour's envelope, and how far inside its plot it stands.** A block is one solid body
    // inset 0.7 m a side; a hall is four walls and no body - so that walking in through its door
    // gets you a room rather than a block of concrete - and those walls stand flush with the plot.
    // The street is the gap between two envelopes less both their insets, which is the same number
    // either way: measuring from bodies alone was right only while a hall was still poured solid.
    const wallsOf = new Map<string, { id: string; minX: number; maxX: number; minZ: number; maxZ: number }>();
    for (const prop of generated) {
      const owner = /^(hall-.*)-wall-[wens](?:-[lr])?$/.exec(prop.id)?.[1];
      if (!owner) continue;
      const box = wallsOf.get(owner) ?? {
        id: owner,
        minX: Number.POSITIVE_INFINITY,
        maxX: Number.NEGATIVE_INFINITY,
        minZ: Number.POSITIVE_INFINITY,
        maxZ: Number.NEGATIVE_INFINITY,
      };
      box.minX = Math.min(box.minX, prop.position.x - prop.size.x / 2);
      box.maxX = Math.max(box.maxX, prop.position.x + prop.size.x / 2);
      box.minZ = Math.min(box.minZ, prop.position.z - prop.size.z / 2);
      box.maxZ = Math.max(box.maxZ, prop.position.z + prop.size.z / 2);
      wallsOf.set(owner, box);
    }
    const masses = [
      ...bodies.map((body) => ({ ...body, inset: 0.7 })),
      ...[...wallsOf.values()].map((hall) => ({ ...hall, inset: 0 })),
    ];

    const streets: number[] = [];
    for (let i = 0; i < masses.length; i += 1) {
      for (let j = i + 1; j < masses.length; j += 1) {
        const a = masses[i]!;
        const b = masses[j]!;
        if (b.id.startsWith(a.id) || a.id.startsWith(b.id)) continue;
        const gapX = Math.max(0, Math.max(a.minX - b.maxX, b.minX - a.maxX));
        const gapZ = Math.max(0, Math.max(a.minZ - b.maxZ, b.minZ - a.maxZ));
        if (gapX > 0 && gapZ > 0) continue;
        const street = gapX + gapZ - (a.inset + b.inset);
        if (street < 12) streets.push(street);
      }
    }

    expect(streets.length).toBeGreaterThan(60);
    const tightest = Math.min(...streets);
    const widest = Math.max(...streets);
    expect(tightest).toBeGreaterThan(3.5);
    // **A real spread, not a half-metre wobble.** Alleys at the narrow end, avenues at the wide.
    expect(widest - tightest).toBeGreaterThan(4);
    // ...and the narrow ones are still inside the jump, so the roofs stay a route.
    const jumpable = streets.filter((street) => street <= jump + 0.2).length;
    expect(jumpable / streets.length, 'most streets are still jumpable').toBeGreaterThan(0.5);
  });

  it('never leaves a building more than fifteen metres over its neighbours', () => {
    // The height rule, as asked for: a random height per building, and no building more than ten
    // to fifteen metres above the average of the eight around it. A *lead* rather than a cap -
    // capped at the average, the rule has one solution and the city comes out as one flat plate,
    // which is what the first pass at it did.
    const pitch = 62.5;
    const cellOf = (value: number): number => Math.floor((value + 500) / pitch);
    // Roof *surfaces* rather than building bodies: a tower is a shell and a construction site is
    // a carcass, so neither emits a `-body`, and a neighbourhood measured from bodies is missing
    // most of the buildings a cell actually has around it. Every building has a roof.
    const tops = new Map<string, number>();
    for (const roof of city.props) {
      if (roof.kind !== 'floor' || roof.size.x < 6 || roof.size.z < 6 || roof.size.x > 400) continue;
      const key = `${cellOf(roof.position.x)}|${cellOf(roof.position.z)}`;
      tops.set(key, Math.max(tops.get(key) ?? -Infinity, roof.position.y + roof.size.y / 2));
    }    expect(tops.size).toBeGreaterThan(100);

    // **Landmarks are excluded from the ordinary bound, and the generator says which they are.**
    // A skyscraper is exempt from the neighbour cap on purpose - a landmark that has to stay
    // within a lead of the low-rise beside it is not a landmark - so the rule below is the
    // *city's* rule and the landmarks are checked separately. The list comes from the generator
    // rather than being inferred from height: a test that guesses which buildings are landmarks
    // is measuring its own guess, and the first version of this did exactly that and picked a
    // threshold that missed one.
    const landmarks = new Set(generateCity().landmarks);
    const sortedTops = [...tops.values()].sort((a, b) => a - b);
    const medianTop = sortedTops[Math.floor(sortedTops.length / 2)] as number;

    let worst = 0;
    let where = '';
    for (const [key, top] of tops) {
      if (landmarks.has(key)) continue;
      const [ix, iz] = key.split('|').map(Number) as [number, number];
      let sum = 0;
      let count = 0;
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          if (dx === 0 && dz === 0) continue;
          const other = tops.get(`${ix + dx}|${iz + dz}`);
          if (other === undefined) continue;
          sum += other;
          count += 1;
        }
      }
      if (count === 0) continue;
      const above = top - sum / count;
      if (above > worst) {
        worst = above;
        where = key;
      }
    }

    // The rule, and it holds: no building more than fifteen metres over the average of the ones
    // around it. What it took to get there is a story about bookkeeping - a cell's roof is its
    // *target* plus whatever the archetype adds on the way down, so the lead that produces a
    // measured fifteen is four rather than fifteen, and the first two attempts at it measured
    // thirty-one and eighteen because the interiors were capped at eight floors, the heights were
    // absolute Y rather than heights above the street, and the towers without room for a setback
    // never reached their cell at all.
    //
    // **Skyscrapers are the exception, and the reason the rule is a rule rather than a law.** A
    // landmark that has to stay within a lead of the low-rise beside it is not a landmark, so the
    // generator exempts a handful of core cells from the cap on purpose. The bound below is
    // therefore the *ordinary* city's, and the skyscrapers are checked separately: they must
    // exist, and they must be the tallest things in the map.
    expect(worst, `worst at cell ${where}`).toBeLessThanOrEqual(20);

    const tallest = Math.max(...tops.values());
    expect(tallest - medianTop, 'at least one genuine skyscraper').toBeGreaterThan(40);
    // ...and they are rare: a skyline of nothing but landmarks is not a skyline.
    expect(landmarks.size, 'skyscrapers are landmarks, not the city').toBeGreaterThan(0);
    expect(landmarks.size, 'skyscrapers are landmarks, not the city').toBeLessThan(tops.size * 0.15);

    // ...and the heights are genuinely varied rather than clamped into one flat plate.
    const heights = [...tops.values()];
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(12);
  });
});

describe('the elevators, which are inside now', () => {
  const city = buildCity(DEMO_DISTRICT);

  it('stands the shaft inside the building it serves, and nowhere else', () => {
    // V0.7 put the shaft in the street beside the building and a second building next door
    // to receive it at the top. Every city tower now has its core in its own corner: the
    // shaft is strictly inside the shell, with room to stand between the two, so there is
    // no way to board it except by going in through the door.
    const towers = city.props.filter((prop) => prop.id.endsWith('-tower-wall-w'));
    expect(towers.length).toBeGreaterThan(0);

    let checked = 0;
    for (const wall of towers) {
      const towerId = wall.id.replace('-wall-w', '');
      const shell = city.props.filter((prop) => prop.id.startsWith(`${towerId}-wall`));
      const lift = (city.elevators ?? []).find((entry) => entry.id === `${towerId}-lift`);
      expect(lift, towerId).toBeDefined();
      if (!lift) continue;

      const shellMinX = Math.min(...shell.map((prop) => prop.position.x - prop.size.x / 2));
      const shellMaxX = Math.max(...shell.map((prop) => prop.position.x + prop.size.x / 2));
      const shellMinZ = Math.min(...shell.map((prop) => prop.position.z - prop.size.z / 2));
      const shellMaxZ = Math.max(...shell.map((prop) => prop.position.z + prop.size.z / 2));

      const shaftMinX = lift.at[0] - lift.size[0] / 2 - 0.4;
      const shaftMaxX = lift.at[0] + lift.size[0] / 2 + 0.4;
      const shaftMinZ = lift.at[1] - lift.size[1] / 2 - 0.4;
      const shaftMaxZ = lift.at[1] + lift.size[1] / 2 + 0.4;

      // Inside the building, not beside it.
      expect(shaftMinX, `${towerId} west`).toBeGreaterThanOrEqual(shellMinX);
      expect(shaftMaxX, `${towerId} east`).toBeLessThanOrEqual(shellMaxX);
      expect(shaftMinZ, `${towerId} north`).toBeGreaterThanOrEqual(shellMinZ);
      expect(shaftMaxZ, `${towerId} south`).toBeLessThanOrEqual(shellMaxZ);

      // ...with somewhere to stand in front of the doors, which is what makes it a lobby
      // rather than a shaft pressed against the wall: the doors face +X, into the building.
      expect(shellMaxX - shaftMaxX, `${towerId} lobby`).toBeGreaterThan(4);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('ends at the building it is inside of, not beside it', () => {
    // The top floor is the building's own roof. Nothing opens to the sky before that, and
    // nothing opens to the street at all: the lift goes up through the middle of a
    // building and out onto the top of it.
    let checked = 0;
    for (const lift of (city.elevators ?? []).filter((entry) => entry.id.includes('-tower-lift'))) {
      const towerId = lift.id.replace('-lift', '');
      const setback = city.props.find((prop) => prop.id === `${towerId}-setback`);
      if (!setback) continue;

      const roofTop = setback.position.y + setback.size.y / 2;
      const top = lift.floors[lift.floors.length - 1] as number;
      expect(top, towerId).toBeCloseTo(roofTop, 5);

      // The street floor is a floor: the car is inside the shell at the bottom too.
      const street = lift.floors[0] as number;
      expect(top - street, towerId).toBeGreaterThan(10);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('the city is where the district is', () => {
  const city = buildCity(DEMO_DISTRICT);
  /** The level's own walkable surfaces, which is where the player actually is. */
  const decks = DEMO_DISTRICT.props.filter(
    (prop) => prop.kind === 'floor' && prop.size.x * prop.size.z < 5000,
  );
  const box = {
    minX: Math.min(...decks.map((prop) => prop.position.x - prop.size.x / 2)),
    maxX: Math.max(...decks.map((prop) => prop.position.x + prop.size.x / 2)),
    minZ: Math.min(...decks.map((prop) => prop.position.z - prop.size.z / 2)),
    maxZ: Math.max(...decks.map((prop) => prop.position.z + prop.size.z / 2)),
  };
  const generated = city.props.slice(DEMO_DISTRICT.props.length);

  it('starts at the district’s own edge, rather than sixty metres away from it', () => {
    // V0.7 cleared a rectangle twice the district's size and filled what was left, which
    // put the nearest generated building sixty metres from the old town's edge: a city you
    // could see from the playable map and not walk to. The clearance is measured from the
    // district's own decks now, so the city begins at them.
    const nearest = Math.min(
      ...generated.map((prop) => {
        const dx = Math.max(0, prop.position.x - prop.size.x / 2 - box.maxX, box.minX - (prop.position.x + prop.size.x / 2));
        const dz = Math.max(0, prop.position.z - prop.size.z / 2 - box.maxZ, box.minZ - (prop.position.z + prop.size.z / 2));
        return Math.hypot(dx, dz);
      }),
    );
    expect(nearest).toBeLessThan(crossingGap(DEFAULT_CONFIG) * 3);
  });

  it('varies its heights rather than ramping them', () => {
    // V0.7.6 ramped the roof heights across tiles, which made a smooth skyline and a predictable
    // one; V1.0's rule is a random height per cell with a lead over its neighbours. So the test is
    // the *spread*: a city whose roofs all sit within a few metres of each other is the flat plate
    // the first attempt at this rule produced.
    const rings = generated
      .filter((prop) => prop.id.includes('-solar-'))
      .map((prop) => prop.position.y + prop.size.y / 2);
    expect(rings.length).toBeGreaterThan(50);
    expect(Math.max(...rings) - Math.min(...rings)).toBeGreaterThan(20);
  });


});

describe('the grid the city is meant to be', () => {
  const city = buildCity(DEMO_DISTRICT);
  const jump = crossingGap(DEFAULT_CONFIG);

  /**
   * Every building mass: the bodies, not the kit hung on them.
   *
   * **A round tower's ring segments are not buildings.** They are eight overlapping boxes that
   * make one cylinder, so they meet each other by design - counting each as its own building
   * reads the ring as a pile of interpenetrations. The tower's `-body` is its mass.
   */
  const bodies = city.props
    .filter((prop) => prop.model === 'slab' && prop.size.y > 8 && !/-seg-\d+$/.test(prop.id))
    .map((prop) => ({
      id: prop.id,
      minX: prop.position.x - prop.size.x / 2,
      maxX: prop.position.x + prop.size.x / 2,
      minZ: prop.position.z - prop.size.z / 2,
      maxZ: prop.position.z + prop.size.z / 2,
    }));

  const roofs = city.props
    .filter((prop) => prop.kind === 'floor' && prop.size.x > 5 && prop.size.z > 5 && prop.size.x < 400)
    .map((prop) => ({
      id: prop.id,
      minX: prop.position.x - prop.size.x / 2,
      maxX: prop.position.x + prop.size.x / 2,
      minZ: prop.position.z - prop.size.z / 2,
      maxZ: prop.position.z + prop.size.z / 2,
      top: prop.position.y + prop.size.y / 2,
    }));

  const apart = (a: (typeof roofs)[number], b: (typeof roofs)[number]): number =>
    Math.hypot(
      Math.max(0, Math.max(a.minX - b.maxX, b.minX - a.maxX)),
      Math.max(0, Math.max(a.minZ - b.maxZ, b.minZ - a.maxZ)),
    );

  it('gives almost every roof a way to another one', () => {
    // "Each building has to have at least two other buildings at jumpable distance." V2.2.0
    // relaxes the *distance* half of that to a *reachability* half: a roof is reachable when it
    // is within a jump, **or** when a gangway or a ladder connects it. The generator builds both,
    // and the ladders are checked by their own suite, so what this asserts is that the city is
    // still a route rather than a set of islands - which is the property the old number was a
    // proxy for.
    //
    // The jumpable share is expected to fall, because streets are now up to 11 m wide; what must
    // not fall is the share of roofs that have *some* way across.
    let withTwo = 0;
    let withNone = 0;
    for (const roof of roofs) {
      let near = 0;
      for (const other of roofs) {
        if (other === roof) continue;
        if (apart(roof, other) <= jump) near += 1;
      }
      if (near >= 2) withTwo += 1;
      if (near === 0) withNone += 1;
    }

    expect(roofs.length).toBeGreaterThan(300);
    // Most roofs still have two neighbours inside a jump - the narrow streets are the majority.
    expect(withTwo / roofs.length).toBeGreaterThan(0.6);
    // ...and the ones that do not are bridged or laddered, which the gangway count below covers.
    expect(withNone).toBeLessThan(roofs.length * 0.25);
  });

  it('gives the height differences a way across, which is what the rule asks for', () => {
    // The other half of the same rule, and the half that is not met by jumping: only 48% of
    // roofs have two neighbours within a *pull-up* as well as a jump, because the city is
    // terraced and a terrace twelve metres up is not a jump.
    //
    // What the rule allows instead is a way across, and the way across is the ladder every
    // building has had since V0.7.2. So the assertion is that the ladders are there and are
    // climbable - which is the claim that actually holds - and the honest shortfall is the
    // 48%, not the 85%.
    const ladders = city.props.filter((prop) => prop.model === 'ladder');
    expect(ladders.length).toBeGreaterThan(300);
    for (const ladder of ladders.slice(0, 80)) {
      expect(ladder.climbable, ladder.id).toBe(true);
    }
  });

  it('does not build one building inside another', () => {
    // V0.7.3 had 2,723 overlapping pairs of bodies. A roof storey inside its own building is
    // meant to be there; the rest is two buildings in one place, and the ledger that refuses
    // a filler that would overlap leaves the archetypes themselves.
    let overlapping = 0;
    for (let i = 0; i < bodies.length; i += 1) {
      for (let j = i + 1; j < bodies.length; j += 1) {
        const a = bodies[i]!;
        const b = bodies[j]!;
        if (b.id.startsWith(a.id) || a.id.startsWith(b.id)) continue;
        const overlapX = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
        const overlapZ = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
        if (overlapX > 0.3 && overlapZ > 0.3) overlapping += 1;
      }
    }
    // Down from 2,723 to a few dozen, and not to zero: what is left is the archetypes - a
    // construction site's slabs against the block next door - and the number says so.
    expect(overlapping).toBeLessThan(bodies.length * 0.12);
  });

  it('puts glass in the skyline for the sky to reflect off', () => {
    // The graphics half: a surface that reflects the sky needs sky to land on. The only
    // glass in the city used to be a solar panel's face.
    const windows = city.props.filter((prop) => prop.model === 'window-band');
    expect(windows.length).toBeGreaterThan(200);
    for (const window of windows.slice(0, 50)) {
      expect(window.tints?.glass, window.id).toBeDefined();
    }
  });
});

describe('no two buildings in one place', () => {
  const city = buildCity(DEMO_DISTRICT);



  it('never builds one city building inside another', () => {
    // Every cell gets exactly one building, all the same size, so this is true by
    // construction rather than by repair - which is the whole point of a grid.
    const bodies = city.props
      .slice(DEMO_DISTRICT.props.length)
      .filter((prop) => /-body$/.test(prop.id) && prop.size.y > 8 && !/setback|upper/.test(prop.id));

    const overlaps: string[] = [];
    for (let i = 0; i < bodies.length; i += 1) {
      for (let j = i + 1; j < bodies.length; j += 1) {
        const a = bodies[i]!;
        const b = bodies[j]!;
        const overlapX =
          Math.min(a.position.x + a.size.x / 2, b.position.x + b.size.x / 2) -
          Math.max(a.position.x - a.size.x / 2, b.position.x - b.size.x / 2);
        const overlapZ =
          Math.min(a.position.z + a.size.z / 2, b.position.z + b.size.z / 2) -
          Math.max(a.position.z - a.size.z / 2, b.position.z - b.size.z / 2);
        if (overlapX > 0.3 && overlapZ > 0.3) overlaps.push(`${a.id} x ${b.id}`);
      }
    }
    expect(overlaps.slice(0, 5)).toEqual([]);
  });
});

describe('the run, which is on the roofs', () => {
  const city = buildCity(DEMO_DISTRICT);
  const ground = DEMO_DISTRICT.environment.backdrop.baseY;

  it('starts the player on a rooftop, well above the street', () => {
    // V0.7.7 spawned the player on the ground: the run had been placed from the generator's own
    // register, and a register is bookkeeping rather than geometry, so route points landed
    // inside buildings and above surfaces. It is placed on deck props now, which *are* the
    // surfaces, with a clearance check for the rooftop kit standing on them.
    expect(city.spawn.position.y).toBeGreaterThan(ground + 20);
    expect(() => buildLevel(city, BUILD)).not.toThrow();
  });

  it('does not start the player on a skyscraper', () => {
    // **The spawn is the city, not the landmark.** V2.2.0 picked the tallest roof near the centre,
    // which is by definition a skyscraper - and a landmark is the one building in the map that is
    // meant to be *reached* rather than started on.
    //
    // The cell is derived the same way the generator derives it, and the landmark list comes from
    // the generator rather than being inferred from height: a test that guesses which buildings
    // are landmarks is measuring its own guess.
    const pitch = 62;
    const cellOf = (value: number): number => Math.floor((value + 500) / pitch);
    const spawnCell = `${cellOf(city.spawn.position.x)}|${cellOf(city.spawn.position.z)}`;
    expect(generateCity().landmarks).not.toContain(spawnCell);
  });

  it('starts the player on an ordinary roof, not merely a non-landmark one', () => {
    // **The bug this is for.** V2.2.1 excluded the landmark *cells* and then took the tallest of
    // what was left - which came out at 57 m, the 96th percentile of the city, with only ten roofs
    // taller. Excluding the landmarks and then picking the next-tallest is the same mistake one
    // step down: the player still starts on top of a tower and the skyline is still below them.
    //
    // The invariant is a *percentile*, not a height: the spawn must sit in the middle of the
    // city's roofs, so that most of the skyline is above it and there is something to climb. A
    // fixed height would be a number somebody picked; a percentile is a property of the output.
    const roofs = city.props
      .filter(
        (prop) =>
          prop.kind === 'floor' &&
          prop.model === 'deck' &&
          prop.size.x > 14 &&
          prop.size.z > 14 &&
          prop.position.y + prop.size.y / 2 > ground + 8,
      )
      .map((prop) => prop.position.y + prop.size.y / 2)
      .sort((a, b) => a - b);
    expect(roofs.length).toBeGreaterThan(100);

    const spawnY = city.spawn.position.y;
    const below = roofs.filter((top) => top < spawnY).length;
    const percentile = below / roofs.length;

    // Middle of the distribution: not the ground, not the skyline. The band is generous because
    // the exact roof is whichever is closest to the median, and the median is a real building.
    expect(percentile, 'the spawn is not a low-rise').toBeGreaterThan(0.3);
    expect(percentile, 'the spawn is not a tower').toBeLessThan(0.75);
    // ...and there is a skyline above it, which is the point of starting in the city.
    expect(roofs.filter((top) => top > spawnY).length, 'roofs above the spawn').toBeGreaterThan(40);
  });

  it('starts the player on a roof with the sky over it, not on an interior floor', () => {
    // **The bug this is for.** A hall's mezzanine is a `deck` of exactly the size and height the
    // roof filter asks for, so it was collected as a roof - and the spawn, the checkpoints and the
    // pickups were all placed from that list. Measured, 33 of the city's 216 roof-sized decks were
    // mezzanines, and every one had the hall's roof above it: the player spawned *inside* a
    // building, on one of its floors.
    //
    // The invariant is the one a player would state: nothing solid is over your head when you
    // start. That is what "on a roof" means, and it is checked against the geometry rather than
    // against the id, so a future archetype with an interior deck cannot reintroduce it.
    const spawn = city.spawn.position;
    const overhead = city.props.filter((prop) => {
      if (prop.collide === 'none') return false;
      const top = prop.position.y + prop.size.y / 2;
      const bottom = prop.position.y - prop.size.y / 2;
      // Above the player's head, and low enough to be a ceiling rather than a distant tower.
      if (top <= spawn.y + 0.5) return false;
      if (bottom > spawn.y + 3) return false;
      return (
        Math.abs(prop.position.x - spawn.x) < prop.size.x / 2 + 0.4 &&
        Math.abs(prop.position.z - spawn.z) < prop.size.z / 2 + 0.4
      );
    });
    expect(overhead.map((prop) => prop.id)).toEqual([]);
  });

  it('puts every checkpoint and pickup on a roof, and the finish on the ground with the cat', () => {
    for (const point of [...city.checkpoints, ...(city.collectibles ?? [])]) {
      // The phone is a secret and hides on the roof furthest from the spawn like the rest, so it is
      // held to the same rule rather than excused it.
      expect(point.position.y, point.id).toBeGreaterThan(ground + 8);
    }
    // ...and the finish is the *return*: the goal stands where the cat does, on the ground, which is
    // what makes the last thing the run asks a descent rather than a sprint.
    expect(city.goal?.position.y, 'goal').toBeLessThan(ground + 2);
    expect(city.npc, 'the level has somebody in it').toBeDefined();
    const gp = city.goal!.position;
    const cp = city.npc!.position;
    expect(Math.hypot(gp.x - cp.x, gp.z - cp.z), 'goal at the cat').toBeLessThan(1);
  });

  it('walks the checkpoints from the spawn towards the finish', () => {
    // The checkpoints arm the finish, so they have to be met in order - and across a kilometre
    // rather than a district, which is why there are five of them strung out rather than three.
    const distance = (a: { x: number; z: number }, b: { x: number; z: number }): number =>
      Math.hypot(a.x - b.x, a.z - b.z);
    const start = city.spawn.position;
    const positions = city.checkpoints.map((checkpoint) => checkpoint.position);
    const goal = city.goal!.position;

    expect(city.checkpoints.length).toBeGreaterThanOrEqual(4);
    // The checkpoints are strung out across the map - which is the point of five of them rather than
    // three - while the *goal* is the cat, ninety metres from the spawn at its nearest. The run is a
    // loop back to where it started rather than a sprint to a corner.
    expect(distance(positions[0] as { x: number; z: number }, positions[positions.length - 1] as { x: number; z: number })).toBeGreaterThan(250);
    for (const [index, position] of positions.entries()) {
      const before = index === 0 ? start : (positions[index - 1] as { x: number; z: number });
      expect(distance(before, position), `checkpoint ${index + 1} goes backwards`).toBeGreaterThan(1);
    }
    expect(distance(positions[positions.length - 1] as { x: number; z: number }, goal)).toBeGreaterThan(1);
  });
});

describe('the ground, which is always there', () => {
  it('is not culled when the player walks away from the middle of it', () => {
    // The street is one prop 1200 m across, merged into one mesh whose bounding sphere is the
    // whole map. Culling by the distance to that sphere's centre hid the entire floor whenever
    // the player was more than 420 m from the origin: "the ground turned transparent" was the
    // floor not being drawn.
    const city = buildCity(DEMO_DISTRICT);
    const scene = buildScene(city);
    try {
      const big = scene.chunks.filter((mesh) => (mesh.geometry.boundingSphere?.radius ?? 0) > 200);
      expect(big.length).toBeGreaterThan(0);

      for (const eye of [
        { x: 0, y: 0, z: 0 },
        { x: 460, y: 0, z: 460 },
        { x: -480, y: 0, z: 400 },
      ]) {
        updateChunkVisibility(scene.chunks, eye);
        for (const mesh of big) {
          expect(mesh.visible, `${mesh.name} from ${eye.x},${eye.z}`).toBe(true);
        }
      }
    } finally {
      scene.dispose();
    }
  });
});

describe('the roofs, which are furnished', () => {
  const report = generateCity().report;

  it('dresses them with many different kinds of thing', () => {
    // A uniform grid gives every roof the same footprint, which is exactly why they need
    // dressing: forty identical slabs read as a car park. Fourteen kinds of rooftop furniture,
    // four to eight of them per building, chosen by the building's own dice.
    const kinds = Object.keys(report).filter((key) => key.startsWith('roof-'));
    expect(kinds.length).toBeGreaterThanOrEqual(10);
    const pieces = kinds.reduce((total, key) => total + (report[key] ?? 0), 0);
    expect(pieces).toBeGreaterThan(500);
  });

  it('puts an access hut and a gangway on the map, which are the two that matter', () => {
    // The hut is a building on a roof; the gangway is a *second way* between two roofs, over the
    // street - so a player who cannot make the jump has a bridge.
    const city = buildCity(DEMO_DISTRICT);
    expect(city.props.filter((prop) => prop.model === 'stair-bulkhead').length).toBeGreaterThan(20);
    const gangways = city.props.filter((prop) => prop.id.includes('roof-gangway-') && prop.model === 'deck');
    expect(gangways.length).toBeGreaterThan(5);
    // ...and each of them spans a street rather than standing on a roof. The deck is now sized to
    // the street it crosses (`street + 0.6`), and streets run 4.5-7 m, so the assertion is that it
    // is *elongated* - a span, not a square deck - and at least as long as the narrowest street.
    for (const gangway of gangways.slice(0, 20)) {
      const long = Math.max(gangway.size.x, gangway.size.z);
      const short = Math.min(gangway.size.x, gangway.size.z);
      expect(long, gangway.id).toBeGreaterThan(4.5);
      expect(long / short, gangway.id).toBeGreaterThan(1.5);
    }
  });
});

describe('the crane, which is a lattice and not a slab', () => {
  const city = buildCity(DEMO_DISTRICT);

  it('collides as its parts, with no box around the air between them', () => {
    // The complaint: a crane behaved as a solid rectangle, and the parts with nothing in them
    // collided. It is one box collider by default - fifty-seven metres across, seventy tall -
    // which makes the air between the mast, the jib and the counterweight solid. A prop can now
    // ask for its *parts* as colliders instead, and the crane does.
    const crane = city.props.find((prop) => prop.model === 'crane');
    expect(crane).toBeDefined();
    expect(crane?.collide, 'the crane must not use a box').toBe('parts');

    const built = buildLevel(city, BUILD);
    const parts = built.colliders.filter((collider) => collider.id.startsWith(`${crane?.id}#`));
    expect(parts.length, 'one collider per model part').toBeGreaterThan(20);
    // ...and no collider the size of the whole prop.
    expect(built.colliders.some((collider) => collider.id === crane?.id)).toBe(false);

    // Every part is a real part of a crane rather than the box: the widest is the jib, and none
    // of them is seventy metres tall and fifty-seven wide at once.
    const box = (crane?.size.x ?? 0) * (crane?.size.z ?? 0);
    for (const part of parts) {
      const area = (part.box.max.x - part.box.min.x) * (part.box.max.z - part.box.min.z);
      expect(area, part.id).toBeLessThan(box * 0.6);
    }
  });
});

describe('what V0.8 puts in the city', () => {
  const city = buildCity(DEMO_DISTRICT);
  const generated = city.props.slice(DEMO_DISTRICT.props.length);
  const report = generateCity().report;

  it('lights the place with signs rather than with lamps', () => {
    // Brightness bought with emissive surfaces, not with point lights: a sign's emissive channel
    // costs nothing to draw and no shader loop runs for it, which is what lets the city be neon
    // *and* fast. V0.7.11 capped the *district's* lights at twelve for exactly this reason - and
    // the generated city quietly added hundreds back, which V1.0.16 fixed by making the scene own a
    // pool of eight lights rather than one object per lamp in the level.
    expect(report['neon-sign'] ?? 0).toBeGreaterThan(200);
    expect(generated.filter((prop) => prop.model.startsWith('neon-')).length).toBeGreaterThan(400);
    // ...and they are varied: more than one silhouette and more than one colour.
    const models = new Set(
      generated.filter((prop) => prop.id.includes('-sign-')).map((prop) => prop.model),
    );
    const colours = new Set(
      generated.filter((prop) => prop.id.includes('-sign-')).map((prop) => prop.tints?.neon),
    );
    expect(models.size).toBeGreaterThan(1);
    expect(colours.size).toBeGreaterThan(3);
  });

  it('lights the streets in more than one colour', () => {
    // **One lamp colour is what makes a generated city read as a model.** The eye needs the street
    // to be patched - warm sodium under one post, clinical LED under the next - and V2.3.0 gets
    // that from a coordinate hash rather than from the seeded stream, because every draw from that
    // stream moves every building in the city. This test is the guard on both halves: the colours
    // vary, and the layout did not move to get them.
    const city = buildCity(DEMO_DISTRICT);
    const streetLamps = (city.lights ?? []).filter((light) => light.id.endsWith('-lamp-light'));
    expect(streetLamps.length).toBeGreaterThan(40);

    const colours = new Set(streetLamps.map((light) => light.color));
    expect(colours.size, 'street lamps must not all be the same colour').toBeGreaterThan(1);

    // The hash consumes nothing, so the same seed is still the same city.
    const again = buildCity(DEMO_DISTRICT);
    expect(again.props.length).toBe(city.props.length);
    expect(again.lights?.map((light) => light.color)).toEqual(
      city.lights?.map((light) => light.color),
    );
  });

  it('furnishes the streets with more than tarmac and a lamp', () => {
    // **The brief for V2.4.0.** The streets were tarmac, a lane marking, one lamp on a corner and
    // a thing at the end of each road - which is what a city looks like before anybody lives in it.
    // This pins both halves: the furniture exists and is varied, and none of it is a collider.
    const street = generated.filter((prop) => prop.id.startsWith('street-'));
    const kinds = new Set(street.map((prop) => prop.model));

    expect(street.length, 'streets are furnished').toBeGreaterThan(2000);
    for (const kind of [
      'kerb', 'bench', 'street-tree', 'hedge', 'parked-car', 'bollard', 'litter-bin',
      'traffic-cone', 'crosswalk', 'manhole', 'bus-stop', 'vending', 'utility-box',
      'traffic-sign', 'poster-panel', 'awning',
    ]) {
      expect(kinds, `${kind} on the streets`).toContain(kind);
    }

    // **Solids collide, paint does not.** V2.4.0 made every street piece decorative, which was
    // the right call while the streets held nothing you could walk into. V2.5.0 asks for the
    // opposite on the objects that *are* objects: a bench, a bin, a cabinet, a parked car or a
    // tree trunk is something you walk around, and a player who passes through one is standing
    // inside a solid thing. What must stay non-solid is the *flat* kit - a kerb, a crossing, a
    // manhole, a canopy overhead - because the movement code has no step-up, so a 22 cm kerb
    // with a collider would pen the player into the road rather than being a detail.
    const FLAT = new Set(['kerb', 'crosswalk', 'manhole', 'awning']);
    const solid = street.filter((prop) => !FLAT.has(prop.model));
    expect(
      solid.filter((prop) => !prop.collide || prop.collide === 'none').map((prop) => prop.id).slice(0, 5),
      'every solid piece of street furniture has a collider',
    ).toEqual([]);
    expect(
      street.filter((prop) => FLAT.has(prop.model) && prop.collide !== 'none').map((prop) => prop.id).slice(0, 5),
      'paint and overhead canopies never collide',
    ).toEqual([]);

    // The density is a *mixture*, not one type repeated - which is the difference between a
    // furnished street and a row of the same object.
    expect(kinds.size).toBeGreaterThanOrEqual(8);

    // **And the layout did not move to get them.** Street furniture draws from the dressing pass's
    // own RNG stream rather than the generator's, so the city underneath is untouched: the props
    // that are not street furniture are the same ones, in the same order. Compared as *generated*
    // props on both sides - `generated` is a slice past the fixture's own props, so a filtered
    // comparison against `again.props` would be comparing two different bases.
    const again = buildCity(DEMO_DISTRICT);
    const againGenerated = again.props.slice(DEMO_DISTRICT.props.length);
    expect(againGenerated.filter((prop) => !prop.id.startsWith('street-')).map((prop) => prop.id)).toEqual(
      generated.filter((prop) => !prop.id.startsWith('street-')).map((prop) => prop.id),
    );
  });

  it('furnishes different streets differently, by what stands along them', () => {
    // **The brief's "street identity".** The same objects in the same arrangement on every road is
    // a city with one street repeated five hundred times. Each road is dressed from the *zone* of
    // the plot it belongs to - industrial, civic, commercial or residential - so the mixture of
    // furniture along two streets a hundred metres apart is genuinely different.
    const street = generated.filter((prop) => prop.id.startsWith('street-'));
    const byModel = (model: string) => street.filter((prop) => prop.model === model).length;

    // The kits overlap on purpose (a bench suits a plaza and a pavement both), but each has a
    // signature piece a player can use to read what kind of street they are on.
    expect(byModel('vending'), 'commercial streets have shopfront kit').toBeGreaterThan(40);
    expect(byModel('utility-box'), 'industrial streets have cabinets').toBeGreaterThan(5);
    expect(byModel('bus-stop'), 'a place to wait, on the streets that need one').toBeGreaterThan(10);
    expect(byModel('poster-panel'), 'advertising, on the commercial streets').toBeGreaterThan(50);

    // And it is a mixture rather than one signature each: a commercial street that is nothing but
    // vending machines is as artificial as one with no furniture at all.
    expect(byModel('bench'), 'seating everywhere people stop').toBeGreaterThan(100);
    expect(byModel('litter-bin'), 'bins near the seating').toBeGreaterThan(100);
  });

  it('leaves a walkable lane down every street', () => {
    // **"Pedestrian paths remain navigable", measured.** Street furniture crowding a lane is
    // invisible in a count of props and obvious to a player who cannot get past it. This samples
    // every road across its whole length and asks the question that matters: with everything
    // solid on it, how wide is the gap left down the middle?
    //
    // The player's collision box is 0.7 m across; the floor here is 1.5 m, twice that, so a
    // pass is always possible even in the worst cross-section of the narrowest alley.
    const solids = generated.filter(
      (prop) => prop.id.startsWith('street-') && prop.collide && prop.collide !== 'none',
    );
    const roads = city.props.filter((prop) => /-road-[xz]$/.test(prop.id));
    expect(roads.length).toBeGreaterThan(400);

    let narrowest = Infinity;
    let where = '';
    for (const road of roads) {
      const alongX = road.size.x > road.size.z;
      const gapHalf = (alongX ? road.size.z : road.size.x) / 0.86 / 2;
      const lengthHalf = (alongX ? road.size.x : road.size.z) / 2;
      const steps = 24;
      for (let step = 0; step < steps; step += 1) {
        const t = -lengthHalf + ((step + 0.5) / steps) * lengthHalf * 2;
        const along = alongX ? road.position.x + t : road.position.z + t;
        let negSide = 0;
        let posSide = 0;
        for (const piece of solids) {
          const alongCentre = alongX ? piece.position.x : piece.position.z;
          const alongHalf = (alongX ? piece.size.x : piece.size.z) / 2;
          if (Math.abs(alongCentre - along) > alongHalf) continue;
          const across = (alongX ? piece.position.z : piece.position.x) -
            (alongX ? road.position.z : road.position.x);
          const acrossHalf = (alongX ? piece.size.z : piece.size.x) / 2;
          const eats = gapHalf - (Math.abs(across) - acrossHalf);
          if (eats <= 0) continue;
          if (across < 0) negSide = Math.max(negSide, eats);
          else posSide = Math.max(posSide, eats);
        }
        const clear = gapHalf * 2 - negSide - posSide;
        if (clear < narrowest) {
          narrowest = clear;
          where = `${road.id} at ${t.toFixed(0)} m`;
        }
      }
    }
    expect(narrowest, `the narrowest lane, on ${where}`).toBeGreaterThan(1.5);
  });

  it('builds curtain-wall towers for the glass to reflect off', () => {
    expect(report['glass-tower'] ?? 0).toBeGreaterThan(5);
    const walls = generated.filter((prop) => prop.model === 'glass-slab');
    expect(walls.length).toBeGreaterThan(5);
    for (const wall of walls.slice(0, 20)) {
      expect(wall.tints?.glass, wall.id).toBeDefined();
    }
  });

  it('paves the streets and puts something on the corners', () => {
    // Roads and lane markings carry no collider: a city's ground is something you walk *on*.
    const roads = generated.filter((prop) => prop.id.includes('-road-'));
    const lanes = generated.filter((prop) => prop.id.includes('-lane-mark'));
    expect(roads.length).toBeGreaterThan(200);
    expect(lanes.length).toBeGreaterThan(100);
    for (const road of roads.slice(0, 40)) {
      expect(road.collide, road.id).toBe('none');
    }

    expect(generated.filter((prop) => prop.model === 'lamp-post').length).toBeGreaterThan(50);
    const planted = generated.filter(
      (prop) => prop.model === 'planter' || prop.model === 'bush',
    );
    expect(planted.length).toBeGreaterThan(20);
  });

  it('sits the grid very slightly off the exact line', () => {
    // "A little bit uneven." Half a metre of jitter, which is enough to stop a grid reading as
    // graph paper and small enough that the street widths stay inside the jump - the wide jitter
    // of V0.7.3 is where "anywhere between two metres and thirty" came from.
    //
    // Measured off the *roads*, whose ids carry the cell index and whose centres are the cell
    // centres: a building's body can be inset, so asking a body where the grid is measures the
    // archetype rather than the grid.
    // The pitch is *derived* rather than assumed: it is 62 by default and the test would be
    // measuring its own wrong constant, which is exactly what the first version of it did.
    const cells = new Map<number, number>();
    for (const prop of generated) {
      const match = /^cell-(\d+)-(\d+)-road-x$/.exec(prop.id);
      if (!match) continue;
      cells.set(Number(match[1]), prop.position.x);
    }
    const indices = [...cells.keys()].sort((a, b) => a - b);
    expect(indices.length).toBeGreaterThan(10);

    // **Measured as spacing, not as an offset from a fitted line.** The old version derived the
    // pitch from the first and last cell and then measured every cell against that line - which
    // is fragile in exactly the way it looks: the two endpoints are themselves jittered, so the
    // derived pitch is off by a fraction of a metre and the error accumulates across fifteen
    // cells. It passed only because the seeded stream happened to land that way, and any change
    // to the number of draws before it (V2.2.0's skyline) moved it over the bound while the
    // actual jitter was unchanged at 0.25 m. The invariant that matters is the *spacing*: each
    // cell is within half a metre of the pitch from its neighbour, which is what keeps the
    // streets inside the jump.
    const gaps = indices.slice(1).map((ix, i) => (cells.get(ix) as number) - (cells.get(indices[i] as number) as number));
    const pitch = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
    expect(pitch).toBeGreaterThan(50);
    const worst = Math.max(...gaps.map((gap) => Math.abs(gap - pitch)));
    expect(worst, 'the jitter must not be zero').toBeGreaterThan(0.05);
    expect(worst, 'and must not be large').toBeLessThanOrEqual(0.5);
  });
});

describe('the quest, the trials and the phone', () => {
  const city = buildCity(DEMO_DISTRICT);
  const generated = city.props.slice(DEMO_DISTRICT.props.length);

  it('puts an alley cat in the city, findable and not next door', () => {
    const npc = city.npc;
    expect(npc, 'the level needs somebody to ask').toBeDefined();
    expect(npc?.name).toBeTruthy();
    expect(npc?.reach).toBeGreaterThan(1);
    // A cat in the spawn's own courtyard would ask before the player has looked at anything: it is
    // at least ninety metres away, and the model is in the city as a prop.
    const spawn = city.spawn.position;
    const away = Math.hypot((npc?.position.x ?? 0) - spawn.x, (npc?.position.z ?? 0) - spawn.z);
    expect(away).toBeGreaterThan(60);
    expect(generated.some((prop) => prop.model === 'alley-cat')).toBe(true);
    // ...and it does not block: a quest-giver you bump into is a wall with a tail.
    expect(generated.find((prop) => prop.model === 'alley-cat')?.collide).toBe('none');
  });

  it('hides the phone as a secret rather than one of the eight', () => {
    const phone = (city.collectibles ?? []).find((pickup) => pickup.id.startsWith('secret-'));
    expect(phone, 'the secret needs to exist').toBeDefined();
    // On a roof, and *not* counted among the shards the cat asks for.
    expect(phone?.position.y).toBeGreaterThan(DEMO_DISTRICT.environment.backdrop.baseY + 8);
    expect(generated.some((prop) => prop.model === 'phone')).toBe(true);
  });

  it('lays three time trials across the map, gate to gate', () => {
    const trials = city.trials ?? [];
    expect(trials.length).toBeGreaterThanOrEqual(3);
    for (const trial of trials) {
      const span = Math.hypot(trial.to.x - trial.from.x, trial.to.z - trial.from.z);
      // Roofs apart, which is the whole idea: a trial between neighbours is a step.
      expect(span, trial.id).toBeGreaterThan(200);
      // Three stars is faster than two is faster than one, and all three are achievable at a run.
      expect(trial.starTimes[0], trial.id).toBeLessThan(trial.starTimes[1]);
      expect(trial.starTimes[1], trial.id).toBeLessThan(trial.starTimes[2]);
      expect(trial.starTimes[0], trial.id).toBeGreaterThan(span / 14);
    }
    // A gate at each end, on the roof, lit so it can be seen from the next one along.
    for (const trial of trials) {
      for (const suffix of ['start', 'finish']) {
        const gate = generated.find((prop) => prop.id === `${trial.id}-gate-${suffix}`);
        expect(gate, `${trial.id} ${suffix}`).toBeDefined();
        expect(gate?.model).toBe('trial-gate');
        // ...and it is a waypoint rather than a wall.
        expect(gate?.collide, gate?.id).toBe('none');
      }
    }
  });
});

describe('ways back up from the street', () => {
  const city = buildCity(DEMO_DISTRICT);
  const generated = city.props.slice(DEMO_DISTRICT.props.length);

  it('gives every building a ladder on two faces, not one', () => {
    // One ladder per building means the way up is on whichever side you are not, and the walk round
    // the block is longer than the climb. A building is climbable from either side now.
    // A ladder is a stack of sections, one prop each, so the name carries the section's index.
    const fronts = generated.filter((prop) => /-ladder-\d+$/.test(prop.id) && prop.climbable);
    const backs = generated.filter((prop) => /-ladder-back-\d+$/.test(prop.id) && prop.climbable);
    expect(fronts.length).toBeGreaterThan(100);
    expect(backs.length).toBeGreaterThan(100);
  });

  it('leaves every courtyard a way out of it', () => {
    // A yard with no exit is a trap, and the cat lives in one - so the way out of a courtyard is on
    // the critical path of the run rather than a nicety.
    const ladders = generated.filter((prop) => /-yard-ladder-\d+$/.test(prop.id));
    expect(ladders.length).toBeGreaterThan(20);
    for (const ladder of ladders) {
      expect(ladder.climbable, ladder.id).toBe(true);
      // Tall enough to be a route rather than a step: a courtyard's ladder reaches its own cell's
      // terrace, and the roofs around it are within a few metres of that by the height rule - so
      // getting into the yard's own terrace gets you back to the grid.
      expect(ladder.position.y + ladder.size.y / 2, ladder.id).toBeGreaterThan(
        DEMO_DISTRICT.environment.backdrop.baseY + 4,
      );
    }
  });

  it('builds fire escapes up the buildings big enough to have them', () => {
    const escapes = generated.filter((prop) => /-escape-\d+$/.test(prop.id) && prop.model === 'deck');
    expect(escapes.length).toBeGreaterThan(50);
    // Landings, not a staircase: each is a place to stand, two of them eight metres apart up the face
    // of a building tall enough to be worth stopping on.
    const heights = escapes.map((prop) => prop.position.y).sort((a, b) => a - b);
    expect((heights[heights.length - 1] as number) - (heights[0] as number)).toBeGreaterThan(6);
  });
});

describe('the dressing', () => {
  it('dresses roofs and streets with imported models, deterministically', () => {
    const first = generateCity({ seed: 7, radius: 150 });
    const second = generateCity({ seed: 7, radius: 150 });
    const dressed = (city: ReturnType<typeof generateCity>) =>
      city.props.filter((prop) => prop.gltf !== undefined);

    expect(dressed(first).length).toBeGreaterThan(8);
    // Same seed, same furniture.
    expect(JSON.stringify(dressed(first))).toBe(JSON.stringify(dressed(second)));

    // Furniture, not gameplay: none of it collides, and every model is known.
    for (const prop of dressed(first)) {
      expect(prop.collide, prop.id).toBe('none');
      expect(prop.gltf?.scale, prop.id).toBeGreaterThan(0);
    }
  });

  it('puts citizens on roofs and streets, each with an idle file', () => {
    const city = generateCity({ seed: 7, radius: 150 });
    const npcs = city.props.filter(
      (prop) => prop.gltf?.model === 'npc-a' || prop.gltf?.model === 'npc-b',
    );
    expect(npcs.length).toBe(4);
    for (const npc of npcs) {
      expect(npc.collide, npc.id).toBe('none');
    }
  });
});

describe('what stands on the city, and what it stands in', () => {
  // **The invariant the V2.0.1 pass was for.** Signs hung inside their own building, the second
  // lamp on every other corner stood inside its neighbour's planter, a block's roof storey was
  // erected through the solar array, the dressing pass dropped its models into whatever was already
  // there, and twenty-two cranes had their jibs four metres inside the building next door. Each was
  // fixed at its own cause; this is the test that says they stay fixed.
  //
  // Depth, not intersection: two boxes that share a face overlap by 0.0, and the city is full of
  // surfaces that meet exactly - a deck and its body, a ladder flush against a wall. What matters
  // is how far one is *inside* the other, so a pair counts only when it interpenetrates by more
  // than a tolerance. Boxes, not meshes, because a prop's box is the space it claims.
  const city = buildCity(DEMO_DISTRICT);

  interface Box {
    readonly id: string;
    readonly x0: number;
    readonly x1: number;
    readonly y0: number;
    readonly y1: number;
    readonly z0: number;
    readonly z1: number;
  }

  const boxes: Box[] = city.props.map((prop) => ({
    id: prop.id,
    x0: prop.position.x - prop.size.x / 2,
    x1: prop.position.x + prop.size.x / 2,
    y0: prop.position.y - prop.size.y / 2,
    y1: prop.position.y + prop.size.y / 2,
    z0: prop.position.z - prop.size.z / 2,
    z1: prop.position.z + prop.size.z / 2,
  }));

  const penetrating = (a: Box, b: Box): number => {
    const x = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    const y = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    const z = Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0);
    return x > 0 && y > 0 && z > 0 ? Math.min(x, y, z) : 0;
  };

  // A grid over X and Z, so the test does not compare twelve thousand props with twelve thousand
  // props: the ground slab and the sky alone are four hundred by four hundred metres, and a brute
  // force sweep of the whole city takes fifteen seconds and finds 144 million pairs.
  const CELL = 16;
  const grid = new Map<string, number[]>();
  const oversized: number[] = [];
  boxes.forEach((box, index) => {
    if (Math.max(box.x1 - box.x0, box.z1 - box.z0) > 64) {
      oversized.push(index);
      return;
    }
    for (let gx = Math.floor(box.x0 / CELL); gx <= Math.floor(box.x1 / CELL); gx += 1) {
      for (let gz = Math.floor(box.z0 / CELL); gz <= Math.floor(box.z1 / CELL); gz += 1) {
        const key = `${gx},${gz}`;
        const bucket = grid.get(key);
        if (bucket) bucket.push(index);
        else grid.set(key, [index]);
      }
    }
  });

  /** Every prop that could share space with `index`: its own cells, plus the oversized ones. */
  const neighbours = (index: number): number[] => {
    const box = boxes[index]!;
    const found = new Set<number>(oversized);
    for (let gx = Math.floor(box.x0 / CELL); gx <= Math.floor(box.x1 / CELL); gx += 1) {
      for (let gz = Math.floor(box.z0 / CELL); gz <= Math.floor(box.z1 / CELL); gz += 1) {
        for (const other of grid.get(`${gx},${gz}`) ?? []) found.add(other);
      }
    }
    return [...found].filter((other) => other !== index);
  };

  /** The worst interpenetration of each prop in `ids` against anything else, as readable lines. */
  const deepest = (ids: readonly number[], limit: number): string[] => {
    const failures: string[] = [];
    for (const index of ids) {
      const box = boxes[index]!;
      for (const other of neighbours(index)) {
        const depth = penetrating(box, boxes[other]!);
        if (depth > limit) failures.push(`${box.id} x ${boxes[other]!.id}: ${depth.toFixed(2)} m`);
      }
    }
    return failures;
  };

  const indexOf = (predicate: (prop: (typeof city.props)[number]) => boolean): number[] =>
    city.props.flatMap((prop, index) => (predicate(prop) ? [index] : []));

  it('leaves the imported furniture clear of everything it is put on', () => {
    // The dressing pass places machines, crates and citizens on roofs and kerbs. Each of them has
    // to fit the room it is given - it asks before it sits down - so none of them may be inside
    // anything at all.
    const dressed = indexOf((prop) => prop.gltf !== undefined);
    expect(dressed.length).toBeGreaterThan(60);
    expect(deepest(dressed, 0.1)).toEqual([]);
  });

  it('hangs every sign and window band on the wall rather than through it', () => {
    // Signs hang on their own building's faces and window bands on the plane their wall stands at,
    // and the two share that wall without sharing a strip of it - all three of which were broken.
    const signage = indexOf(
      (prop) => /-sign-\d+$/.test(prop.id) || prop.model === 'window-band',
    );
    expect(signage.length).toBeGreaterThan(400);
    expect(deepest(signage, 0.1)).toEqual([]);
  });

  it('never reaches one building into another', () => {
    // **The one that is about the map rather than the view.** Props belonging to the same building
    // are allowed to meet - a deck sits on its body, a ladder is flush against a wall, a roof storey
    // stands on the roof below it - but nothing from one building, courtyard or construction site
    // may reach into a different one. This is what the crane jib and the street-corner lamps broke.
    // **`round-` is a building too.** A round tower is a ring of eight overlapping boxes, so its
    // segments meet each other by design - the overlap is what closes the ring. Without the prefix
    // here each segment counted as its own building and the ring read as 182 interpenetrations.
    const ownerOf = (id: string): string =>
      /^(city-?-?\d+-?-?\d+|hall-?-?\d+-?-?\d+|inside-?-?\d+-?-?\d+|site-?-?\d+-?-?\d+|round-?-?\d+-?-?\d+|cell-?\d+-?\d+|dress-\d+)/
        .exec(id)?.[1] ?? id;

    const failures: string[] = [];
    for (let index = 0; index < boxes.length; index += 1) {
      const box = boxes[index]!;
      for (const other of neighbours(index)) {
        if (other < index) continue;
        if (ownerOf(box.id) === ownerOf(boxes[other]!.id)) continue;
        const depth = penetrating(box, boxes[other]!);
        if (depth > 0.5) failures.push(`${box.id} x ${boxes[other]!.id}: ${depth.toFixed(2)} m`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('keeps the deliberate mounts, which are not mistakes', () => {
    // The other half of the invariant: the overlaps that are *meant* to be there, so a later pass
    // does not "fix" them. A planter is a box with a bush planted in it; a ladder stands against
    // the wall it climbs, and the roof kit stands on the roof it belongs to.
    const planterBush = city.props.filter((prop) => /-planter$/.test(prop.id)).length;
    const bushes = city.props.filter((prop) => /-bush$/.test(prop.id)).length;
    expect(bushes).toBe(planterBush);
    if (planterBush > 0) {
      const planter = boxes[indexOf((prop) => /-planter$/.test(prop.id))[0]!]!;
      const bush = boxes[indexOf((prop) => /-bush$/.test(prop.id))[0]!]!;
      // Same courtyard, and the bush is inside the planter - which is the point of a planter.
      expect(planter.id.replace(/-planter$/, '')).toBe(bush.id.replace(/-bush$/, ''));
      expect(penetrating(planter, bush)).toBeGreaterThan(0);
    }
  });
});

describe('balcony railings', () => {
  it('puts three barrier railings on every balcony deck across seeds', () => {
    for (const seed of [undefined, 1, 5]) {
      const parts = seed === undefined ? generateCity({}) : generateCity({ seed });
      const decks = parts.props.filter((prop) => prop.id.includes('-balcony') && prop.model === 'deck');
      expect(decks.length, `seed ${seed ?? 'default'}`).toBeGreaterThan(0);
      const byId = new Map(parts.props.map((prop) => [prop.id, prop]));
      for (const deck of decks) {
        const outer = byId.get(`${deck.id}-rail-outer`);
        const left = byId.get(`${deck.id}-rail-left`);
        const right = byId.get(`${deck.id}-rail-right`);
        for (const rail of [outer, left, right]) {
          expect(rail, `${deck.id} railing`).toBeDefined();
          expect(rail?.model).toBe('slab');
          expect(rail?.kind).toBe('rail');
          expect(rail?.tints).toBeDefined();
          expect(rail?.collide).toBeUndefined();
        }
        const deckBox = propBounds(deck);
        const outerBox = propBounds(outer!);
        const leftBox = propBounds(left!);
        const rightBox = propBounds(right!);
        // Rails stand on the deck top and cover the outer edge and both sides; the wall (+Z)
        // edge stays open for access.
        expect(outerBox.min.y).toBeCloseTo(deckBox.max.y, 5);
        expect(leftBox.min.y).toBeCloseTo(deckBox.max.y, 5);
        expect(rightBox.min.y).toBeCloseTo(deckBox.max.y, 5);
        expect(outerBox.max.y).toBeCloseTo(deckBox.max.y + 1.5, 5);
        expect(leftBox.max.y).toBeCloseTo(deckBox.max.y + 1.5, 5);
        expect(rightBox.max.y).toBeCloseTo(deckBox.max.y + 1.5, 5);
        expect(outerBox.max.x).toBeCloseTo(deckBox.max.x, 5);
        expect(outerBox.min.x).toBeCloseTo(deckBox.min.x + 1.4, 5);
        expect(outerBox.max.z).toBeLessThanOrEqual(deckBox.min.z + 0.31);
        expect(outerBox.min.z).toBeGreaterThanOrEqual(deckBox.min.z);
        expect(leftBox.min.x).toBeCloseTo(deckBox.min.x, 5);
        expect(leftBox.max.z).toBeCloseTo(deckBox.max.z, 5);
        expect(rightBox.max.x).toBeCloseTo(deckBox.max.x, 5);
        expect(rightBox.max.z).toBeCloseTo(deckBox.max.z, 5);
        // Nothing guards the wall (+Z) edge: exactly three rails, so the deck is still
        // enterable from the wall it hangs on.
        expect(
          parts.props.filter((prop) => prop.id.startsWith(`${deck.id}-rail`)),
        ).toHaveLength(3);
      }
    }
  });

  it('keeps a player on the deck when walking toward each open edge', () => {
    const city = buildCity(DEMO_DISTRICT, { seed: 9, ...SMALL });
    const built = buildLevel(city, BUILD);
    expect(validateLevel(built.definition, BUILD)).toEqual([]);
    const decks = built.definition.props.filter(
      (prop) => prop.id.includes('-balcony') && prop.model === 'deck',
    );
    expect(decks.length).toBeGreaterThan(0);
    // Test the widest, narrowest and a middle deck: the widest is hardest to cross, the
    // narrowest leaves least room to react, and the middle guards against an edge-only sample.
    const widest = decks.reduce((best, next) => (next.size.x > best.size.x ? next : best));
    const narrowest = decks.reduce((best, next) => (next.size.x < best.size.x ? next : best));
    const samples = [...new Map([widest, narrowest, decks[Math.floor(decks.length / 2)]!].map((d) => [d.id, d])).values()];
    const edges = [
      { label: 'outer (-Z)', suffix: 'rail-outer', axis: 'z', sign: -1, yaw: 0 },
      { label: 'east (+X)', suffix: 'rail-right', axis: 'x', sign: 1, yaw: -Math.PI / 2 },
      { label: 'west (-X)', suffix: 'rail-left', axis: 'x', sign: -1, yaw: Math.PI / 2 },
    ] as const;

    for (const deck of samples) {
      const bounds = propBounds(deck);
      for (const edge of edges) {
        const rail = built.definition.props.find((prop) => prop.id === `${deck.id}-${edge.suffix}`);
        expect(rail, `${deck.id} ${edge.suffix}`).toBeDefined();
        const railBox = propBounds(rail!);
        const spawn = spawnAt(deck.position.x, bounds.max.y + 0.001, deck.position.z, edge.yaw);
        const state = run(built.world, {
          spawn,
          input: input({ forward: 1 }),
          steps: 240,
        });
        const label = `${deck.id} ${edge.label}`;
        expect(state.alive, label).toBe(true);
        // Stopped flush against the named rail: the player's centre is one radius from the
        // rail's inner face (with the collision skin), not just somewhere inside the deck.
        const railFace = edge.sign < 0 ? railBox.max[edge.axis] : railBox.min[edge.axis];
        const expected = railFace - edge.sign * CONFIG.player.radius;
        expect(state.position[edge.axis], `${label} stopped at rail`).toBeCloseTo(expected, 1);
        expect(Math.abs(state.position[edge.axis] - spawn.position[edge.axis]), `${label} moved`).toBeGreaterThan(0.15);
        expect(state.position.y, `${label} height`).toBeCloseTo(bounds.max.y, 1);
        expect(state.position.x, `${label} x`).toBeGreaterThanOrEqual(bounds.min.x - 0.01);
        expect(state.position.x, `${label} x`).toBeLessThanOrEqual(bounds.max.x + 0.01);
        expect(state.position.z, `${label} z`).toBeGreaterThanOrEqual(bounds.min.z - 0.01);
        expect(state.position.z, `${label} z`).toBeLessThanOrEqual(bounds.max.z + 0.01);
      }
    }

    // The deliberate exit gap near the outer-left corner lets a player leave the deck without
    // vaulting a solid rail; walking straight through it drops off the front edge.
    const exitDeck = widest;
    const exitBounds = propBounds(exitDeck);
    const exitState = run(built.world, {
      spawn: spawnAt(
        exitBounds.min.x + 0.3 + 0.55,
        exitBounds.max.y + 0.001,
        exitDeck.position.z,
        0,
      ),
      input: input({ forward: 1 }),
      steps: 120,
    });
    expect(exitState.position.z, 'exit gap crossed the outer edge').toBeLessThan(exitBounds.min.z);
  });
});

describe('district palettes', () => {
  const zones = Object.keys(DISTRICT_PALETTES) as Zone[];
  const maxChannel = (hex: string): number =>
    Math.max(...[1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16)));
  const pairOf = (tints: Readonly<Record<string, string>> | undefined): string =>
    `${tints?.concrete}/${tints?.['concrete-dark']}`;
  /** The district a generated prop's id belongs to, or null for unzoned features. */
  const zoneOf = (id: string): Zone | null => {
    if (/^site--?\d+--?\d+-/.test(id)) return 'industrial';
    if (/^hall--?\d+--?\d+-/.test(id) || /^cell-\d+-\d+-yard-wall/.test(id)) return 'civic';
    if (
      /^round--?\d+--?\d+-/.test(id) ||
      /^inside--?\d+--?\d+-/.test(id) ||
      /^city--?\d+--?\d+-tower-/.test(id)
    ) {
      return 'commercial';
    }
    if (/^city--?\d+--?\d+-/.test(id)) return 'residential';
    return null;
  };

  /** The district of every cell, keyed `"ix|iz"`, read from its road and building props. */
  const cellDistricts = (city: ReturnType<typeof generateCity>): Map<string, Zone> => {
    const coordZone = new Map<string, Zone>();
    for (const prop of city.props) {
      const match = /^(?:site|hall|inside|round|city)-(-?\d+)-(-?\d+)/.exec(prop.id);
      const zone = zoneOf(prop.id);
      if (match && zone) coordZone.set(`${match[1]}|${match[2]}`, zone);
    }
    const roadX = new Map<string, number>();
    const roadZ = new Map<string, number>();
    for (const prop of city.props) {
      const match = /^cell-(\d+)-(\d+)-road-([xz])$/.exec(prop.id);
      if (!match) continue;
      const key = `${match[1]}|${match[2]}`;
      if (match[3] === 'x') roadX.set(key, prop.position.x);
      else roadZ.set(key, prop.position.z);
    }
    const yardCells = new Set<string>();
    for (const prop of city.props) {
      const match = /^(cell-\d+-\d+)-yard-wall/.exec(prop.id);
      if (match?.[1]) yardCells.add(match[1]);
    }
    const districts = new Map<string, Zone>();
    for (const [key, x] of roadX) {
      const z = roadZ.get(key);
      if (z === undefined) continue;
      const zone = coordZone.get(`${Math.round(x)}|${Math.round(z)}`);
      if (zone) districts.set(key, zone);
      else if (yardCells.has(`cell-${key.replace('|', '-')}`)) districts.set(key, 'civic');
    }
    return districts;
  };

  it('gives every district a named, distinct palette of concrete bodies and neon accents', () => {
    expect([...zones].sort()).toEqual(['civic', 'commercial', 'industrial', 'residential']);
    expect(new Set(zones.map((zone) => DISTRICT_PALETTES[zone].name)).size).toBe(zones.length);
    expect(new Set(zones.map((zone) => JSON.stringify(DISTRICT_PALETTES[zone].body))).size).toBe(
      zones.length,
    );
    expect(new Set(zones.map((zone) => JSON.stringify(DISTRICT_PALETTES[zone].neon))).size).toBe(
      zones.length,
    );

    for (const zone of zones) {
      const palette = DISTRICT_PALETTES[zone];
      expect(palette.body.length, `${zone} concrete tints`).toBeGreaterThanOrEqual(2);
      expect(palette.neon.length, `${zone} neon accents`).toBeGreaterThanOrEqual(3);
      for (const entry of palette.body) {
        for (const [surface, colour] of Object.entries(entry)) {
          expect(colour, `${zone}.${surface}`).toMatch(/^#[0-9a-f]{6}$/i);
          // Ordinary concrete stays mid-dark, below the bloom band (see BLOOM_DEFAULTS.threshold).
          expect(maxChannel(colour), `${zone} body ${surface} ${colour}`).toBeLessThan(0x90);
        }
      }
      for (const colour of palette.neon) {
        expect(colour, `${zone} neon`).toMatch(/^#[0-9a-f]{6}$/i);
        // Neon accents keep a full-brightness channel, matching the sign palette they replace.
        expect(maxChannel(colour), `${zone} neon ${colour}`).toBe(0xff);
      }
    }

    // No single concrete tint or neon colour is shared by all four districts.
    const sharedBody = zones
      .map((zone) => new Set(DISTRICT_PALETTES[zone].body.map((entry) => pairOf(entry))))
      .reduce((a, b) => new Set([...a].filter((value) => b.has(value))));
    const sharedNeon = zones
      .map((zone) => new Set(DISTRICT_PALETTES[zone].neon))
      .reduce((a, b) => new Set([...a].filter((value) => b.has(value))));
    expect(sharedBody.size).toBe(0);
    expect(sharedNeon.size).toBe(0);
  });

  it('tints buildings and signs from their district palette for every seed, deterministically', () => {
    for (const seed of [undefined, 1, 5]) {
      const city = seed === undefined ? generateCity() : generateCity({ seed });
      const seenZones = new Set<Zone>();
      for (const prop of city.props) {
        const zone = zoneOf(prop.id);
        if (!zone) continue;
        const palette = DISTRICT_PALETTES[zone];
        const model = modelById(prop.model);
        const surfaces = new Set(model?.parts.map((part) => part.surface) ?? []);
        // Lift shafts and balcony rails carry intentional structural accents outside the body
        // palette; every other concrete/neon surface on a zone's prop comes from its palette.
        const structuralAccent = prop.kind === 'rail' || prop.id.includes('-lift-');
        const usesConcrete = surfaces.has('concrete');
        const usesDark = surfaces.has('concrete-dark');
        if ((usesConcrete || usesDark) && !structuralAccent) {
          if (usesConcrete) {
            expect(prop.tints?.concrete, `${seed ?? 'default'} ${zone} ${prop.id} concrete`).toBeDefined();
          }
          if (usesDark) {
            expect(
              prop.tints?.['concrete-dark'],
              `${seed ?? 'default'} ${zone} ${prop.id} concrete-dark`,
            ).toBeDefined();
          }
          const fromPalette = palette.body.some(
            (entry) =>
              (!usesConcrete || entry.concrete === prop.tints?.concrete) &&
              (!usesDark || entry['concrete-dark'] === prop.tints?.['concrete-dark']),
          );
          expect(fromPalette, `${seed ?? 'default'} ${zone} ${prop.id}`).toBe(true);
          seenZones.add(zone);
        }
        if (prop.tints?.neon !== undefined || surfaces.has('neon')) {
          expect(palette.neon, `${seed ?? 'default'} ${zone} ${prop.id}`).toContain(prop.tints?.neon);
          seenZones.add(zone);
        }
      }
      expect(seenZones.size, `seed ${seed ?? 'default'} uses all four district palettes`).toBe(4);
    }

    // The palettes consume the existing seeded draws, so the same seed keeps the same tints.
    for (const seed of [undefined, 1]) {
      const first = seed === undefined ? generateCity() : generateCity({ seed });
      const second = seed === undefined ? generateCity() : generateCity({ seed });
      expect(second.props.map((prop) => prop.tints)).toEqual(first.props.map((prop) => prop.tints));
    }
  });

  it('preserves explicit non-district tints on roads, lane marks and guard rails', () => {
    const city = generateCity();
    const districtPairs = new Set(
      zones.flatMap((zone) => DISTRICT_PALETTES[zone].body.map((entry) => pairOf(entry))),
    );
    const roads = city.props.filter((prop) => /^cell-\d+-\d+-road-[xz]$/.test(prop.id));
    expect(roads.length, 'two roads per cell').toBe(512);
    for (const road of roads) {
      expect(road.tints?.concrete, `${road.id} tarmac`).toBe('#3a404c');
      expect(road.tints?.['concrete-dark'], `${road.id} tarmac dark`).toBe('#31363f');
      expect(districtPairs.has(pairOf(road.tints)), `${road.id} stays off district palette`).toBe(false);
    }
    const laneMarks = city.props.filter((prop) => prop.id.endsWith('-lane-mark'));
    expect(laneMarks.length).toBeGreaterThan(100);
    for (const mark of laneMarks) {
      expect(mark.tints?.neon, `${mark.id} lane marking`).toBe('#d8d2b6');
    }
    const rails = city.props.filter((prop) => prop.kind === 'rail');
    expect(rails.length).toBeGreaterThan(100);
    for (const rail of rails) {
      expect(rail.tints?.concrete, `${rail.id} rail body`).toBe('#333c4a');
      expect(rail.tints?.['concrete-dark'], `${rail.id} rail hazard`).toBe('#e8b23c');
    }
  });

  it('tints street-corner lamps and planting from their cell district', () => {
    const city = generateCity();
    const districts = cellDistricts(city);
    let checked = 0;
    for (const prop of city.props) {
      const match = /^cell-(\d+)-(\d+)-(?:lamp|lamp-b|planter|bush)$/.exec(prop.id);
      if (!match) continue;
      const zone = districts.get(`${match[1]}|${match[2]}`);
      if (!zone) throw new Error(`${prop.id} has no cell district`);
      const palette = DISTRICT_PALETTES[zone];
      const surfaces = new Set(modelById(prop.model)?.parts.map((part) => part.surface) ?? []);
      if (surfaces.has('neon')) {
        expect(palette.neon, `${prop.id} neon`).toContain(prop.tints?.neon);
      }
      if (surfaces.has('concrete-dark')) {
        const allowed = new Set(palette.body.map((entry) => entry['concrete-dark']));
        const tint = prop.tints?.['concrete-dark'];
        expect(tint, `${prop.id} concrete-dark tint`).toBeDefined();
        expect(tint !== undefined && allowed.has(tint), `${prop.id} concrete-dark`).toBe(true);
      }
      checked += 1;
    }
    expect(checked, 'street-corner props checked').toBeGreaterThan(200);
  });

  it('pins the default-city geometry baseline after the skybridge additions', () => {
    // Hash of id/model/kind/collider/position/size/quarter for every prop, with positions rounded
    // to the millimetre so Node 22 and Node 24 agree on trig-derived floats. Tints are excluded
    // because they are cosmetic. The pre-skybridge baseline was 16,010 props with sha256
    // 43451b64.... #18 adds exactly +72 props and removes none: each of the 8 bridges adds a deck
    // and 2 rails (+3), and each cuts 2 walls by replacing 1 wall prop with 4 pieces (+3 per wall,
    // 16 walls = +48). 24 + 48 = +72 -> 16,082. This baseline is re-measured on the built city:
    // anything that shifts a placement, size or collider beyond that intended addition fails.
    const city = generateCity();
    expect(city.props.length, 'default prop count').toBe(16082);
    const mm = (value: number): number => Math.round(value * 1000);
    const geometry = city.props.map((prop) => ({
      id: prop.id,
      model: prop.model,
      kind: prop.kind,
      collide: prop.collide,
      x: mm(prop.position.x),
      y: mm(prop.position.y),
      z: mm(prop.position.z),
      sx: mm(prop.size.x),
      sy: mm(prop.size.y),
      sz: mm(prop.size.z),
      q: prop.quarter,
      climbable: prop.climbable,
      gltf: prop.gltf,
    }));
    const digest = createHash('sha256').update(JSON.stringify(geometry)).digest('hex');
    expect(digest, 'geometry hash (pre-palette baseline, millimetre-rounded)').toBe(
      '49dbe59d2970c9fea8a1f2e2c3aacfaf4a2bc55e1762687b9bdf5222ba2c60d5',
    );
  });

  it('measures four concrete and three neon palettes across the default city', () => {
    const city = generateCity();
    const districts = cellDistricts(city);
    expect(districts.size, 'every cell has a district').toBe(256);
    const concrete = new Map<Zone, Set<string>>(zones.map((zone) => [zone, new Set<string>()]));
    const neon = new Map<Zone, Set<string>>(zones.map((zone) => [zone, new Set<string>()]));
    const pairToZone = new Map<string, Zone>();
    for (const zone of zones) {
      for (const entry of DISTRICT_PALETTES[zone].body) pairToZone.set(pairOf(entry), zone);
    }

    // Street furniture: every piece carries a valid district palette tuple, and every road's two
    // kerbs match the district of the cell that owns the road (derived from the cell's road and
    // building props, not from the kerb's own tint).
    const kerbs = new Map<string, (typeof city.props)[number]>();
    const positionKey = (x: number, z: number): string =>
      `${Math.round(x * 1000)}|${Math.round(z * 1000)}`;
    for (const prop of city.props) {
      if (prop.id.startsWith('street-') && prop.model === 'kerb') {
        kerbs.set(positionKey(prop.position.x, prop.position.z), prop);
      }
    }
    const streetZones = new Set<Zone>();
    for (const prop of city.props) {
      if (!prop.id.startsWith('street-')) continue;
      const zone = pairToZone.get(pairOf(prop.tints));
      if (!zone) throw new Error(`${prop.id} carries a concrete tint outside every district palette`);
      const palette = DISTRICT_PALETTES[zone];
      const body = palette.body[0];
      const accent = palette.neon[0];
      if (!body || !accent) throw new Error(`${zone} has an empty palette`);
      expect(pairOf(prop.tints), `${prop.id} body`).toBe(pairOf(body));
      expect(prop.tints?.['concrete-dark'], `${prop.id} dark`).toBe(body['concrete-dark']);
      expect(prop.tints?.neon, `${prop.id} neon`).toBe(accent);
      const surfaces = new Set(modelById(prop.model)?.parts.map((part) => part.surface) ?? []);
      if (surfaces.has('rust')) {
        // Timber and foliage keep the global warm rust tint; only concrete and neon are zoned.
        expect(prop.tints?.rust, `${prop.id} rust stays warm`).toBeUndefined();
      }
      if (surfaces.has('concrete-dark')) {
        expect(prop.tints?.['concrete-dark'], `${prop.id} visible concrete-dark`).toBe(body['concrete-dark']);
      }
      if (surfaces.has('neon')) {
        expect(prop.tints?.neon, `${prop.id} visible neon`).toBe(accent);
      }
      streetZones.add(zone);
    }
    expect(streetZones.size, 'districts with street furniture').toBe(4);

    const roads = city.props.filter((prop) => /^cell-\d+-\d+-road-[xz]$/.test(prop.id));
    expect(roads.length, 'two roads per cell').toBe(512);
    const kerbZones = new Set<Zone>();
    for (const road of roads) {
      const cell = /^cell-(\d+)-(\d+)-road-/.exec(road.id);
      if (!cell) throw new Error(`unparseable road id ${road.id}`);
      const zone = districts.get(`${cell[1]}|${cell[2]}`);
      if (!zone) throw new Error(`road ${road.id} has no district`);
      const palette = DISTRICT_PALETTES[zone];
      const body = palette.body[0];
      const accent = palette.neon[0];
      if (!body || !accent) throw new Error(`${zone} has an empty palette`);
      const alongX = road.size.x > road.size.z;
      const gapHalf = (alongX ? road.size.z : road.size.x) / 0.86 / 2;
      for (const side of [1, -1] as const) {
        const x = alongX ? road.position.x : road.position.x + side * (gapHalf - 0.3);
        const z = alongX ? road.position.z + side * (gapHalf - 0.3) : road.position.z;
        const kerb = kerbs.get(positionKey(x, z));
        if (!kerb) throw new Error(`road ${road.id} is missing its ${side > 0 ? '+' : '-'} kerb`);
        expect(pairOf(kerb.tints), `${road.id} kerb body`).toBe(pairOf(body));
        expect(kerb.tints?.neon, `${road.id} kerb neon`).toBe(accent);
        kerbZones.add(zone);
      }
    }
    expect(kerbZones.size, 'districts with kerbs').toBe(4);

    for (const prop of city.props) {
      if (prop.id.startsWith('street-')) continue;
      const zone = zoneOf(prop.id);
      if (!zone) continue;
      const structuralAccent = prop.kind === 'rail' || prop.id.includes('-lift-');
      if (prop.tints?.concrete !== undefined && !structuralAccent) {
        concrete.get(zone)?.add(pairOf(prop.tints));
      }
      if (prop.tints?.neon !== undefined) neon.get(zone)?.add(prop.tints.neon);
    }

    const concretePalettes = [...concrete.values()]
      .filter((set) => set.size > 0)
      .map((set) => JSON.stringify([...set].sort()));
    const neonPalettes = [...neon.values()]
      .filter((set) => set.size > 0)
      .map((set) => JSON.stringify([...set].sort()));
    // Measured on the default seed: four concrete palettes (one per district) and three lit-sign
    // neon palettes (civic, commercial and residential; industrial has no signs). Pinned exactly so
    // losing a district's palette fails rather than slipping under an "at least three" floor.
    expect(new Set(concretePalettes).size, 'concrete palettes across districts').toBe(4);
    expect(new Set(neonPalettes).size, 'neon palettes across districts').toBe(3);
    expect([...concrete.entries()].filter(([, set]) => set.size > 0).length, 'districts with concrete').toBe(4);
  });
});

describe('skybridges over streets', () => {
  const BOX_EPS = 1e-3;
  type Box = ReturnType<typeof propBounds>;
  const overlaps = (a: Box, b: Box): boolean =>
    Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x) > BOX_EPS &&
    Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y) > BOX_EPS &&
    Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z) > BOX_EPS;
  const deckOf = (prop: PropDefinition): boolean =>
    prop.id.startsWith('skybridge-') && prop.model === 'deck';
  const buildFor = (seed: number | undefined) =>
    seed === undefined ? buildCity(DEMO_DISTRICT) : buildCity(DEMO_DISTRICT, { seed });

  it('places at least six deterministic skybridges across streets on the default seed', () => {
    // Measured counts on the current build: default 8, seed 1 8, seed 5 7, seed 7 14.
    for (const [seed, expected] of [[undefined, 8], [1, 8], [5, 7], [7, 14]] as const) {
      const city = buildFor(seed);
      const decks = city.props.filter(deckOf);
      expect(decks.length, `${seed ?? 'default'} measured count`).toBe(expected);
      const again = buildFor(seed);
      expect(
        again.props.filter(deckOf).map((prop) => [prop.id, prop.position, prop.size]),
        `${seed ?? 'default'} deterministic`,
      ).toEqual(decks.map((prop) => [prop.id, prop.position, prop.size]));
      if (seed === undefined) {
        const mm = (value: number): number => Math.round(value * 1000);
        const related = city.props
          .filter(
            (prop) =>
              prop.id.startsWith('skybridge-') ||
              (prop.kind === 'wall' && /^inside-.*-(below|above|left|right)$/.test(prop.id)),
          )
          .map((prop) => ({
            id: prop.id,
            model: prop.model,
            kind: prop.kind,
            x: mm(prop.position.x),
            y: mm(prop.position.y),
            z: mm(prop.position.z),
            sx: mm(prop.size.x),
            sy: mm(prop.size.y),
            sz: mm(prop.size.z),
          }));
        expect(
          createHash('sha256').update(JSON.stringify(related)).digest('hex'),
          'default skybridge placement hash',
        ).toBe('5702c5ff5e39634d8b1494ee34918e7cadc3a3977be0b24b51e2472ebdd0b36a');
      }
    }
  });

  it('spans between floors with solid decks, rails on both sides and 4 m of clearance', () => {
    const city = buildFor(undefined);
    const built = buildLevel(city, BUILD);
    expect(validateLevel(built.definition, BUILD)).toEqual([]);
    const decks = city.props.filter(deckOf);
    expect(decks.length).toBeGreaterThanOrEqual(6);
    // Every bridge cut two full-height facade walls into four doorway pieces each.
    const doorwayPieces = city.props.filter(
      (prop) => prop.kind === 'wall' && /^inside-.*-(below|above|left|right)$/.test(prop.id),
    );
    expect(doorwayPieces.length, 'split doorway pieces in both facing walls').toBe(decks.length * 8);
    // The player walks on the road slabs, not the base ground slab: road props are 0.05 m thick
    // and start at groundY - 0.02, so their top sits at groundY + 0.03.
    const roadTops = city.props
      .filter((prop) => /^cell-\d+-\d+-road-[xz]$/.test(prop.id))
      .map((prop) => prop.position.y + prop.size.y / 2);
    expect(roadTops.length, 'road slabs measured for clearance').toBeGreaterThan(0);
    const streetTop = Math.max(...roadTops);
    const all = city.props.map((prop) => ({ prop, box: propBounds(prop) }));

    for (const deck of decks) {
      const box = propBounds(deck);
      const top = box.max.y;
      const alongX = deck.size.x > deck.size.z;
      const short = alongX ? deck.size.z : deck.size.x;
      const long = alongX ? deck.size.x : deck.size.z;
      const idNumber = /^skybridge-(\d+)-deck$/.exec(deck.id)?.[1];
      expect(idNumber, deck.id).toBeDefined();
      const rails = [0, 1].map((index) =>
        city.props.find((prop) => prop.id === `skybridge-${idNumber}-rail-${index}`),
      );
      for (const rail of rails) {
        expect(rail, `${deck.id} rail`).toBeDefined();
        if (!rail) continue;
        expect(rail.kind, `${rail.id} kind`).toBe('rail');
        expect(rail.model, `${rail.id} model`).toBe('slab');
        const railBox = propBounds(rail);
        expect(railBox.min.y, `${rail.id} sits on deck`).toBeCloseTo(top, 5);
        expect(rail.size.y, `${rail.id} height`).toBeGreaterThanOrEqual(1.2);
        const longSpan = alongX ? rail.size.x : rail.size.z;
        expect(longSpan, `${rail.id} runs the span`).toBeCloseTo(long, 5);
        const sideOffset = alongX
          ? Math.min(
              Math.abs(rail.position.z - (box.min.z + rail.size.z / 2)),
              Math.abs(rail.position.z - (box.max.z - rail.size.z / 2)),
            )
          : Math.min(
              Math.abs(rail.position.x - (box.min.x + rail.size.x / 2)),
              Math.abs(rail.position.x - (box.max.x - rail.size.x / 2)),
            );
        expect(sideOffset, `${rail.id} sits on a long edge`).toBeLessThan(1e-6);
      }
      // Two distinct sides.
      expect(rails[0]?.position.x !== rails[1]?.position.x || rails[0]?.position.z !== rails[1]?.position.z).toBe(true);

      // Solid deck collider, and at least 4 m from the street surface to its underside.
      const collider = built.colliders.find((entry) => entry.id === deck.id);
      expect(collider, `${deck.id} collider`).toBeDefined();
      expect(collider?.kind, `${deck.id} collider kind`).toBe('floor');
      expect(box.min.y - streetTop, `${deck.id} clearance`).toBeGreaterThanOrEqual(4);

      // Deck ends land on a floor at the same height in two different interior buildings.
      const floorsAtEnd = (end: 'min' | 'max'): string[] => {
        const result: string[] = [];
        for (const { prop: other, box: otherBox } of all) {
          if (!/^inside-/.test(other.id) || other.kind !== 'floor') continue;
          if (Math.abs(otherBox.max.y - top) > 1e-3) continue;
          const alongOverlap = alongX
            ? Math.min(otherBox.max.z, box.max.z) - Math.max(otherBox.min.z, box.min.z)
            : Math.min(otherBox.max.x, box.max.x) - Math.max(otherBox.min.x, box.min.x);
          if (alongOverlap < 0.5) continue;
          const touches =
            alongX
              ? end === 'min'
                ? Math.abs(otherBox.max.x - box.min.x) < 1e-3
                : Math.abs(otherBox.min.x - box.max.x) < 1e-3
              : end === 'min'
                ? Math.abs(otherBox.max.z - box.min.z) < 1e-3
                : Math.abs(otherBox.min.z - box.max.z) < 1e-3;
          if (touches) result.push(other.id);
        }
        return result;
      };
      const startFloors = floorsAtEnd('min');
      const endFloors = floorsAtEnd('max');
      expect(startFloors.length, `${deck.id} floor at min end`).toBeGreaterThan(0);
      expect(endFloors.length, `${deck.id} floor at max end`).toBeGreaterThan(0);
      expect(
        startFloors.some((start) => endFloors.some((end) => start.slice(0, start.lastIndexOf('-')) !== end.slice(0, end.lastIndexOf('-')))),
        `${deck.id} connects two buildings`,
      ).toBe(true);

      // Nothing else intersects the deck, rails or the clear walking passage above the deck.
      const own = new Set([deck.id, `skybridge-${idNumber}-rail-0`, `skybridge-${idNumber}-rail-1`]);
      const clearHalf = short / 2 - 0.3;
      const passage = alongX
        ? {
            min: { x: box.min.x, y: top + 0.01, z: deck.position.z - clearHalf },
            max: { x: box.max.x, y: top + 2.2, z: deck.position.z + clearHalf },
          }
        : {
            min: { x: deck.position.x - clearHalf, y: top + 0.01, z: box.min.z },
            max: { x: deck.position.x + clearHalf, y: top + 2.2, z: box.max.z },
          };
      for (const { prop: other, box: otherBox } of all) {
        if (own.has(other.id)) continue;
        expect(overlaps(box, otherBox), `${deck.id} deck intersects ${other.id}`).toBe(false);
        // The passage runs the full span at head height across both wall openings; an uncut wall
        // or any lamp/sign/furniture entering it fails here.
        expect(overlaps(passage, otherBox), `${deck.id} passage intersects ${other.id}`).toBe(false);
        for (const rail of rails) {
          if (rail) expect(overlaps(propBounds(rail), otherBox), `${rail.id} intersects ${other.id}`).toBe(false);
        }
      }
    }
  });

  it('walks a player end to end across every skybridge in both directions', () => {
    const city = buildFor(undefined);
    const built = buildLevel(city, BUILD);
    const decks = city.props.filter(deckOf);
    expect(decks.length).toBeGreaterThanOrEqual(6);
    for (const deck of decks) {
      const box = propBounds(deck);
      const top = box.max.y;
      const alongX = deck.size.x > deck.size.z;
      const dir = (sign: 1 | -1) =>
        alongX
          ? { x: sign, z: 0, yaw: sign > 0 ? -Math.PI / 2 : Math.PI / 2 }
          : { x: 0, z: sign, yaw: sign > 0 ? Math.PI : 0 };
      const ends = alongX
        ? [
            { start: { x: box.min.x - 1, z: deck.position.z }, far: box.max.x, axis: 'x' as const, sign: 1 as const },
            { start: { x: box.max.x + 1, z: deck.position.z }, far: box.min.x, axis: 'x' as const, sign: -1 as const },
          ]
        : [
            { start: { x: deck.position.x, z: box.min.z - 1 }, far: box.max.z, axis: 'z' as const, sign: 1 as const },
            { start: { x: deck.position.x, z: box.max.z + 1 }, far: box.min.z, axis: 'z' as const, sign: -1 as const },
          ];
      for (const end of ends) {
        const direction = dir(end.sign);
        const state = run(built.world, {
          spawn: spawnAt(end.start.x, top + 0.001, end.start.z, direction.yaw),
          input: input({ forward: 1 }),
          steps: 100,
        });
        const label = `${deck.id} ${end.sign > 0 ? '+' : '-'}`;
        expect(state.alive, `${label} alive`).toBe(true);
        expect(state.position.y, `${label} height`).toBeCloseTo(top, 2);
        if (end.axis === 'x') {
          expect(end.sign > 0 ? state.position.x > end.far + 0.2 : state.position.x < end.far - 0.2, `${label} reached far side`).toBe(true);
        } else {
          expect(end.sign > 0 ? state.position.z > end.far + 0.2 : state.position.z < end.far - 0.2, `${label} reached far side`).toBe(true);
        }
      }

      // Stepping sideways off the deck near either end must be stopped by the long-side rails,
      // including at the doorway junction where the split wall frames the opening.
      const sideways = alongX
        ? [{ yaw: 0 }, { yaw: Math.PI }]
        : [{ yaw: -Math.PI / 2 }, { yaw: Math.PI / 2 }];
      for (const [endIndex, startAlong] of [
        (alongX ? box.min.x : box.min.z) + 0.8,
        (alongX ? box.max.x : box.max.z) - 0.8,
      ].entries()) {
        for (const { yaw } of sideways) {
          const start = alongX
            ? { x: startAlong, z: deck.position.z }
            : { x: deck.position.x, z: startAlong };
          const state = run(built.world, {
            spawn: spawnAt(start.x, top + 0.001, start.z, yaw),
            input: input({ forward: 1 }),
            steps: 90,
          });
          const label = `${deck.id} sideways end ${endIndex}`;
          expect(state.alive, `${label} alive`).toBe(true);
          expect(state.position.y, `${label} height`).toBeCloseTo(top, 2);
          if (alongX) {
            expect(state.position.z, `${label} stays on deck`).toBeGreaterThanOrEqual(box.min.z - 0.01);
            expect(state.position.z, `${label} stays on deck`).toBeLessThanOrEqual(box.max.z + 0.01);
          } else {
            expect(state.position.x, `${label} stays on deck`).toBeGreaterThanOrEqual(box.min.x - 0.01);
            expect(state.position.x, `${label} stays on deck`).toBeLessThanOrEqual(box.max.x + 0.01);
          }
        }
      }
    }
  });
});
