import { describe, expect, it } from 'vitest';
import { FixedUpdate, World, type EntityHandle } from '@forgeax/engine/ecs';
import {
  NavigationAgent,
  NavigationAgentStatus,
  navigationFollowSystem,
  setNavigationPath,
} from '@forgeax/engine/navigation';
import { Transform } from '@forgeax/engine/scene';

/**
 * The corpse rule: a body only walks while its agent is `following`.
 *
 * `killDummy` clears the route with `setNavigationPath(world, root, [])`,
 * which is the only thing standing between a body that dies mid-stride and a
 * corpse that keeps gliding along the waypoints it never finished. The engine
 * decides that from `status`, so the invariant belongs to the engine, not to
 * our code: an empty path must be idle, and an idle agent must not move.
 */
function makeWorld(): World {
  const world = new World();
  world.addSystem(FixedUpdate, navigationFollowSystem);
  return world;
}

function spawnAgent(world: World): EntityHandle {
  const entity = world.spawn().unwrap();
  world.addComponent(entity, {
    component: Transform,
    data: { pos: [0, 0, 0], quat: [0, 0, 0, 1], scale: [1, 1, 1] },
  });
  world.addComponent(entity, {
    component: NavigationAgent,
    data: {
      path: new Float32Array(0),
      waypoint: 0,
      speed: 2,
      status: NavigationAgentStatus.idle,
    },
  });
  return entity;
}

const z = (world: World, entity: EntityHandle): number =>
  world.get(entity, Transform).unwrap().pos[2] as number;

const status = (world: World, entity: EntityHandle): number =>
  world.get(entity, NavigationAgent).unwrap().status as number;

function step(world: World, count: number, dt = 1 / 60): void {
  for (let i = 0; i < count; i += 1) world.update(dt);
}

describe('navigation agent lifetime', () => {
  it('moves a following agent along its route', () => {
    const world = makeWorld();
    const entity = spawnAgent(world);
    setNavigationPath(world, entity, [0, 0, -4]).unwrap();
    expect(status(world, entity)).toBe(NavigationAgentStatus.following);
    step(world, 30);
    // Half a second at 2 m/s.
    expect(z(world, entity)).toBeLessThan(-0.6);
  });

  it('freezes the body the moment the route is cleared', () => {
    const world = makeWorld();
    const entity = spawnAgent(world);
    setNavigationPath(world, entity, [0, 0, -4]).unwrap();
    step(world, 30);
    const atClear = z(world, entity);

    // This is exactly what `killDummy` does: the corpse must stop where it fell.
    setNavigationPath(world, entity, []).unwrap();
    expect(status(world, entity)).toBe(NavigationAgentStatus.idle);
    step(world, 60);
    expect(z(world, entity)).toBe(atClear);
  });

  it('never moves an agent that was spawned idle', () => {
    const world = makeWorld();
    const entity = spawnAgent(world);
    step(world, 60);
    expect(z(world, entity)).toBe(0);
  });
});
