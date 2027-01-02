"""Moss, Shepley's border collie, built from code: the logo (src/app/icon.svg) in 3D.

blender -b --factory-startup -P art/moss.py -- <pose> <folder> [--size 960] [--turn 0]
blender -b --factory-startup -P art/moss.py -- gather <folder> --size 1280 [--frames 0 30 59]

Every shape is a signed distance field: rounded parts that melt into each other,
turned into a mesh. Moss faces -Y, Z is up, and the ground is z = 0.

public/moss/ holds them as WebP (sharp: effort 6, smart subsampling, alpha below
5 cleared). Resting and stuck: 640 x 640, quality 78, alpha 80. Asking, done and
working: rendered at 1280 with --step 0.012, a square of 1140 cut out around
Moss whose lower edge is what he stands on, then 1000 x 1000, 78 and 80. The
gather: as rendered, 70 and 60. Stills: frames 0, 30 and 59, 1240 x 620 cut out
at (20, 90), then 960 x 480, 72 and 80.
"""

import argparse
import math
import sys
from pathlib import Path

import bpy
import numpy as np
import openvdb
from mathutils import Euler, Matrix, Vector

INK = "#15181E"
COAT = "#101216"
WHITE = "#FFFFFF"


def linear(hex_colour):
    channels = [int(hex_colour[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    return [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]


# Shapes. Each takes an (n, 3) array of points and gives the distance to its
# surface: below zero inside.


def turned(degrees):
    return np.array(Euler([math.radians(d) for d in degrees]).to_matrix())


def ellipsoid(centre, radii, turn=(0, 0, 0)):
    centre, radii, m = np.array(centre), np.array(radii), turned(turn)

    def f(p):
        q = (p - centre) @ m
        k0 = np.linalg.norm(q / radii, axis=1)
        k1 = np.linalg.norm(q / radii**2, axis=1)
        return k0 * (k0 - 1) / np.maximum(k1, 1e-6)

    return f


def limb(a, b, ra, rb):
    """A round-ended stick that is as thick as ra at a and rb at b."""
    a, b = np.array(a, float), np.array(b, float)

    def f(p):
        t = np.clip(((p - a) @ (b - a)) / ((b - a) @ (b - a)), 0, 1)
        return np.linalg.norm(p - a - t[:, None] * (b - a), axis=1) - (ra + t * (rb - ra))

    return f


def curve(knots, t):
    """A smooth line through the knots, at t from 0 to 1."""
    knots = np.array(knots, float)
    padded = np.concatenate([[2 * knots[0] - knots[1]], knots, [2 * knots[-1] - knots[-2]]])
    at = np.clip(t, 0, 1) * (len(knots) - 1)
    i = np.minimum(at.astype(int), len(knots) - 2)
    u = (at - i).reshape(-1, *[1] * (knots.ndim - 1))
    a, b, c, d = (padded[i + n] for n in range(4))
    return 0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u**2 + (3 * b - a - 3 * c + d) * u**3)


def path(knots, radii, k=0.03):
    """A thick line through the knots, such as a tail."""
    t = np.linspace(0, 1, 28)
    at, thick = curve(knots, t), curve(radii, t)
    return melt(*[limb(at[i], at[i + 1], thick[i], thick[i + 1]) for i in range(len(t) - 1)], k=k)


def melt(*parts, k):
    """All parts together, with joints rounded by about k."""

    def f(p):
        d = parts[0](p)
        for part in parts[1:]:
            e = part(p)
            h = np.clip(0.5 + 0.5 * (e - d) / k, 0, 1)
            d = e * (1 - h) + d * h - k * h * (1 - h)
        return d

    return f


def carve(shape, tool, k):
    """The shape with the tool pressed into it."""

    def f(p):
        d, e = shape(p), -tool(p)
        h = np.clip(0.5 - 0.5 * (d - e) / k, 0, 1)
        return d * (1 - h) + e * h + k * h * (1 - h)

    return f


def both(*parts):
    return lambda p: np.max([part(p) for part in parts], axis=0)


def either(*parts):
    return lambda p: np.min([part(p) for part in parts], axis=0)


def meshed(name, shape, low, high, step, white=None):
    """The shape as a mesh. `white` is the space in which the coat is white."""
    low = np.array(low, float)
    size = np.ceil((np.array(high) - low) / step).astype(int)
    axes = [low[i] + step * np.arange(size[i]) for i in range(3)]
    # A slab at a time, so that a fine grid fits in memory.
    slabs = []
    for x in axes[0]:
        y, z = np.meshgrid(axes[1], axes[2], indexing="ij")
        points = np.stack([np.full(y.size, x), y.ravel(), z.ravel()], axis=1)
        slabs.append(shape(points).reshape(y.shape))
    field = np.clip(np.stack(slabs) / step, -3, 3).astype(np.float32)
    grid = openvdb.FloatGrid(3.0)
    grid.gridClass = openvdb.GridClass.LEVEL_SET
    grid.copyFromArray(field, tolerance=0)
    points, quads = grid.convertToQuads(isovalue=0)
    points = low + points * step
    mesh = bpy.data.meshes.new(name)
    # OpenVDB winds its faces the other way round.
    mesh.from_pydata(points.tolist(), [], quads[:, ::-1].tolist())
    mesh.shade_smooth()
    if white:
        mesh.attributes.new("white", "FLOAT", "POINT").data.foreach_set(
            "value", -white(points).astype(np.float32)
        )
    thing = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(thing)
    return thing


# Materials.


def material(name, colour, roughness, coat=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    shader = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    shader.inputs["Base Color"].default_value = (*linear(colour), 1)
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Coat Weight"].default_value = coat
    return m, shader


def coat_material():
    """Black, and white where the mesh says so, with an edge that stays sharp."""
    m, shader = material("coat", COAT, 0.5)
    nodes, links = m.node_tree.nodes, m.node_tree.links
    where = nodes.new("ShaderNodeAttribute")
    where.attribute_name = "white"
    edge = nodes.new("ShaderNodeMapRange")
    edge.interpolation_type = "SMOOTHSTEP"
    edge.inputs["From Min"].default_value = -0.004
    edge.inputs["From Max"].default_value = 0.004
    mix = nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    a, b = [s for s in mix.inputs if s.type == "RGBA"]
    a.default_value = (*linear(COAT), 1)
    b.default_value = (*linear("#F4F5F6"), 1)
    links.new(where.outputs["Fac"], edge.inputs["Value"])
    links.new(edge.outputs["Result"], next(s for s in mix.inputs if s.type == "VALUE"))
    links.new(next(s for s in mix.outputs if s.type == "RGBA"), shader.inputs["Base Color"])
    shader.inputs["Sheen Weight"].default_value = 0.08
    shader.inputs["Sheen Roughness"].default_value = 0.4
    return m


# Moss.


def head(step, eyes="open"):
    """The head around its own centre, one ear up and one folded."""
    skull = melt(
        ellipsoid((0, 0.02, 0.02), (0.50, 0.46, 0.45)),
        ellipsoid((-0.27, -0.10, -0.17), (0.25, 0.27, 0.24)),
        ellipsoid((0.27, -0.10, -0.17), (0.25, 0.27, 0.24)),
        ellipsoid((0, -0.40, -0.17), (0.235, 0.27, 0.19)),
        k=0.12,
    )
    up = carve(
        melt(
            ellipsoid((-0.33, 0.04, 0.42), (0.20, 0.11, 0.24), (0, -14, 0)),
            ellipsoid((-0.40, 0.04, 0.62), (0.155, 0.09, 0.215), (0, -14, 0)),
            k=0.10,
        ),
        ellipsoid((-0.375, -0.085, 0.53), (0.10, 0.085, 0.22), (0, -14, 0)),
        k=0.03,
    )
    folded = melt(
        ellipsoid((0.40, 0.03, 0.38), (0.17, 0.09, 0.19), (0, 42, 0)),
        ellipsoid((0.56, -0.05, 0.30), (0.135, 0.075, 0.20), (14, -28, 0)),
        k=0.07,
    )
    shape = melt(skull, melt(up, folded, k=0.01), k=0.07)

    def blaze(p):
        x, y, z = p.T
        # Half its width, from the crown down: narrow, then all of the muzzle.
        width = curve([0.24, 0.285, 0.265, 0.18, 0.115, 0.10, 0.115, 0.125], (z + 0.55) / 1.1)
        # It ends in a round tip behind the crown.
        return np.maximum(np.abs(x + 0.01) - width, y - 0.10)

    things = [meshed("head", shape, (-0.95, -0.85, -0.65), (0.95, 0.65, 1.1), step, blaze)]
    things[0].data.materials.append(coat_material())

    def on_face(x, z):
        """The point of the face in front of (x, z)."""
        y = np.linspace(-0.9, 0.2, 2200)
        d = shape(np.stack([np.full_like(y, x), y, np.full_like(y, z)], axis=1))
        return Vector((x, y[np.argmax(d < 0)], z))

    eye, _ = material("eye", WHITE, 0.25)
    nose, _ = material("nose", INK, 0.28, coat=0.6)
    for x in (-0.235, 0.235):
        if eyes != "open":
            # A closed eye is a line: hanging when asleep, arched when content.
            bend = {"asleep": -0.035, "content": 0.045}[eyes]
            line = [on_face(x + u * 0.066, 0.02 + bend * (1 - u * u)) for u in np.linspace(-1, 1, 9)]
            low, high = np.min(line, axis=0) - 0.05, np.max(line, axis=0) + 0.05
            things.append(meshed("eye", path(line, [0.0125] * 9, k=0.002), low, high, 0.003))
            things[-1].data.materials.append(eye)
            continue
        at = on_face(x, 0.03)
        ball, room = ellipsoid(at, (0.046, 0.03, 0.05), (0, 0, x * 80)), Vector((0.08,) * 3)
        things.append(meshed("eye", ball, at - room, at + room, 0.004))
        things[-1].data.materials.append(eye)
    at = on_face(0, -0.075)
    things.append(
        meshed(
            "nose",
            melt(
                ellipsoid(at + Vector((-0.035, 0.01, 0.012)), (0.065, 0.05, 0.045)),
                ellipsoid(at + Vector((0.035, 0.01, 0.012)), (0.065, 0.05, 0.045)),
                ellipsoid(at + Vector((0, 0.01, -0.025)), (0.045, 0.045, 0.04)),
                k=0.05,
            ),
            at - Vector((0.2,) * 3),
            at + Vector((0.2,) * 3),
            0.005,
        )
    )
    things[-1].data.materials.append(nose)
    whole = bpy.data.objects.new("head", None)
    bpy.context.collection.objects.link(whole)
    for t in things:
        t.parent = whole
    return whole


def dressed(step, shape, white, low, high):
    """Moss's body: the shape in its coat."""
    thing = meshed("body", shape, low, high, step, white)
    thing.data.materials.append(coat_material())
    return thing


def sitting():
    """Sitting up, front legs together, the tail round to one side."""
    legs = [
        melt(
            limb((x, -0.12, 0.72), (x * 0.95, -0.27, 0.12), 0.17, 0.115),
            ellipsoid((x * 0.98, -0.34, 0.085), (0.135, 0.175, 0.095)),
            k=0.06,
        )
        for x in (-0.165, 0.165)
    ]
    haunches = [ellipsoid((s * 0.37, 0.16, 0.29), (0.215, 0.36, 0.29), (0, 0, s * -10)) for s in (-1, 1)]
    hind = [ellipsoid((s * 0.45, -0.20, 0.08), (0.125, 0.20, 0.09), (0, 0, s * -14)) for s in (-1, 1)]
    trunk = melt(
        limb((0, 0.02, 1.14), (0, 0.33, 0.45), 0.36, 0.44),
        ellipsoid((0, -0.11, 0.84), (0.385, 0.30, 0.38)),
        k=0.12,
    )
    tail = path(
        [(0.05, 0.62, 0.24), (0.42, 0.70, 0.15), (0.76, 0.46, 0.17), (0.90, 0.12, 0.19), (0.88, -0.12, 0.25)],
        [0.09, 0.13, 0.165, 0.16, 0.10],
    )
    # The paws only touch what is next to them, so no skin grows between them.
    shape = melt(melt(trunk, *haunches, *legs, k=0.05), *hind, tail, k=0.015)
    chest = ellipsoid((0, -0.46, 0.80), (0.255, 0.36, 0.62))
    socks = both(
        lambda p: p[:, 2] - 0.33 - 0.5 * p[:, 0] ** 2,
        lambda p: p[:, 1] + 0.02,
        lambda p: np.abs(p[:, 0]) - 0.31,
    )
    toes = both(lambda p: p[:, 1] + 0.22, lambda p: p[:, 2] - 0.2)
    tip = ellipsoid((0.90, -0.12, 0.24), (0.24, 0.20, 0.24))
    return shape, either(melt(chest, socks, k=0.09), toes, tip), (-0.8, -0.65, -0.05), (1.1, 1.0, 1.55)


def on_paws(chest, hips, paws, tail):
    """On four legs, or lying on them. The paws are front left and right, then hind."""
    chest, hips = np.array(chest, float), np.array(hips, float)
    trunk = melt(
        limb(chest, hips, 0.36, 0.35),
        ellipsoid(chest + (0, -0.08, 0.02), (0.37, 0.33, 0.37)),
        k=0.12,
    )
    legs, feet, socks = [], [], []
    for i, paw in enumerate(np.array(paws, float)):
        side = -1 if i % 2 == 0 else 1
        if i < 2:
            top = chest + (side * 0.17, 0.02, -0.12)
            legs.append(limb(top, paw + (0, 0.04, 0.03), 0.18, 0.115))
            above = paw + 0.3 * (top - paw)
        else:
            top = hips + (side * 0.2, 0.02, -0.04)
            bend = (top + paw) / 2 + (side * 0.05, -0.2, 0.02)
            legs.append(melt(limb(top, bend, 0.27, 0.19), limb(bend, paw + (0, 0.05, 0.02), 0.17, 0.11), k=0.08))
            above = paw + 0.2 * (bend - paw)
        feet.append(ellipsoid(paw + (0, -0.04, 0), (0.13, 0.175, 0.095)))
        socks.append(limb(paw + (0, -0.06, 0), above, 0.21, 0.17))
    shape = melt(
        melt(trunk, *legs, k=0.06),
        *feet,
        path(tail, [0.09, 0.13, 0.165, 0.16, 0.10]),
        k=0.03,
    )
    bib = ellipsoid(chest + (0, -0.38, -0.02), (0.24, 0.32, 0.44))
    tip = ellipsoid(tail[-1], (0.21, 0.21, 0.21))
    points = np.array([chest, hips, *paws, *tail])
    low, high = points.min(axis=0) - 0.55, points.max(axis=0) + 0.55
    low[2] = -0.06
    return shape, either(bib, tip, *socks), low, high


def put(thing, at, tilt=(0, 0, 0)):
    thing.matrix_world = Matrix.Translation(at) @ Euler([math.radians(d) for d in tilt]).to_matrix().to_4x4()


def resting(step):
    b = on_paws(
        (0, -0.10, 0.36),
        (0, 0.62, 0.36),
        [(-0.24, -0.80, 0.09), (0.24, -0.80, 0.09), (-0.42, 0.25, 0.09), (0.42, 0.25, 0.09)],
        [(0.05, 0.95, 0.24), (0.40, 1.05, 0.16), (0.76, 0.86, 0.17), (0.88, 0.50, 0.18), (0.84, 0.22, 0.22)],
    )
    put(dressed(step, *b), (0, 0, 0), (0, 0, 32))
    put(head(step, "asleep"), Matrix.Rotation(math.radians(32), 3, "Z") @ Vector((0, -0.62, 0.60)), (4, 5, 20))
    # Its back is turned to one of the lamps behind it, so they are dimmer.
    return (0.02, 0, 0.62), 5.9, 200


def working(step):
    b = on_paws(
        (0, -0.32, 0.56),
        (0, 0.52, 0.72),
        [(-0.20, -0.72, 0.30), (0.20, -0.34, 0.09), (-0.22, 0.42, 0.09), (0.24, 0.74, 0.09)],
        [(0, 0.80, 0.70), (0, 1.05, 0.52), (0, 1.28, 0.36), (0, 1.52, 0.30), (0, 1.72, 0.36)],
    )
    put(dressed(step, *b), (0, 0, 0), (0, 0, -52))
    put(head(step), Matrix.Rotation(math.radians(-52), 3, "Z") @ Vector((0, -0.78, 0.86)), (8, 0, -34))
    return (0.05, 0, 0.72), 6.6


def done(step):
    b = on_paws(
        (0, -0.10, 0.44),
        (0, 0.60, 0.36),
        [(-0.20, -0.62, 0.09), (0.20, -0.62, 0.09), (-0.42, 0.25, 0.09), (0.42, 0.25, 0.09)],
        [(0, 0.86, 0.36), (-0.08, 1.10, 0.52), (-0.16, 1.24, 0.80), (-0.10, 1.28, 1.08), (0.04, 1.22, 1.30)],
    )
    put(dressed(step, *b), (0, 0, 0), (0, 0, 28))
    put(head(step, "content"), Matrix.Rotation(math.radians(28), 3, "Z") @ Vector((0, -0.24, 1.10)), (-4, -5, 8))
    return (0, 0, 0.86), 6.2, 200


def stuck(step):
    put(dressed(step, *sitting()), (0, 0, 0), (0, 0, 232))
    put(head(step), (-0.05, 0.05, 1.43), (2, 10, -18))
    return (-0.12, 0.05, 1.12), 6.8


def asking(step):
    # The body a little to one side, the face straight at you.
    put(dressed(step, *sitting()), (0, 0, 0), (0, 0, 16))
    # Up a little and to one side: it wants to know.
    put(head(step), (0, -0.12, 1.43), (-3, 9, 0))
    return (0.08, 0.05, 1.18), 6.4


# The gather: Moss brings the flock together, and one sheep stays apart.


def sheep(step):
    """Wool in balls, an ink face, short ink legs. Faces -Y."""
    balls = []
    for i in range(22):
        z = 1 - 2 * (i + 0.5) / 22
        r, a = math.sqrt(1 - z * z), i * 2.39996
        balls.append(ellipsoid((0.30 * r * math.cos(a), 0.38 * r * math.sin(a), 0.62 + 0.24 * z), (0.19,) * 3))
    tuft = ellipsoid((0, -0.42, 0.92), (0.17, 0.13, 0.12))
    wool = melt(ellipsoid((0, 0, 0.62), (0.36, 0.44, 0.30)), *balls, tuft, k=0.035)
    skin = melt(
        ellipsoid((0, -0.52, 0.74), (0.165, 0.17, 0.215), (-14, 0, 0)),
        ellipsoid((-0.23, -0.44, 0.82), (0.12, 0.05, 0.06), (0, 24, 0)),
        ellipsoid((0.23, -0.44, 0.82), (0.12, 0.05, 0.06), (0, -24, 0)),
        *[limb((x, y, 0.4), (x, y, 0.07), 0.075, 0.065) for x in (-0.17, 0.17) for y in (-0.22, 0.24)],
        k=0.03,
    )
    eyes = either(*[ellipsoid((x, -0.665, 0.79), (0.026, 0.02, 0.03)) for x in (-0.075, 0.075)])
    low, high = (-0.7, -0.8, -0.05), (0.7, 0.7, 1.2)
    made = [
        meshed("wool", wool, low, high, step),
        meshed("skin", skin, low, high, step * 0.7),
        meshed("eyes", eyes, (-0.2, -0.75, 0.7), (0.2, -0.55, 0.9), 0.006),
    ]
    for thing, colour, roughness in zip(made, ("#D9D6CE", INK, WHITE), (0.85, 0.45, 0.25)):
        thing.data.materials.append(material(thing.name, colour, roughness)[0])
    return made


FRAMES = 60  # src/app/(site)/gather-scene.tsx counts on this many.
# Where each sheep starts, where it ends, and which way it looks then.
FLOCK = [
    ((-2.6, -1.5), (-2.75, 0.35), 20),
    ((-0.6, -1.7), (-1.65, 0.05), -8),
    ((1.1, -0.6), (-0.70, 0.75), -30),
    ((-2.7, 2.2), (-2.35, 1.55), 35),
    ((-1.0, 1.1), (-1.35, 1.35), 4),
    ((1.1, 1.9), (-0.45, 2.00), -48),
    ((-0.9, 3.3), (-1.55, 2.55), 12),
]
ALONE = ((2.55, 0.45), 24)
# Moss's way round them, from behind and back to the front.
ROUTE = [(-3.9, 0.7), (-4.1, 2.3), (-2.9, 4.0), (-0.2, 4.6), (2.3, 3.9)]
ROUTE += [(3.9, 2.2), (3.8, 0.0), (2.4, -1.3), (0.75, -1.35)]


def ease(t, a, b):
    u = min(max((t - a) / (b - a), 0), 1)
    return u * u * (3 - 2 * u)


def heading(v):
    """The turn round Z that makes something facing -Y look along v."""
    return math.degrees(math.atan2(v[0], -v[1]))


def between(a, b, u):
    """From one turn to another, the short way round."""
    return a + ((b - a + 180) % 360 - 180) * u


# A stance is chest, hips, four paws, five points of the tail, the head and its tilt.
CROUCH = np.array(
    [(0, -0.32, 0.56), (0, 0.52, 0.72)]
    + [(-0.20, -0.72, 0.09), (0.20, -0.34, 0.09), (-0.22, 0.42, 0.09), (0.24, 0.74, 0.09)]
    + [(0, 0.80, 0.70), (0, 1.05, 0.52), (0, 1.28, 0.36), (0, 1.52, 0.30), (0, 1.72, 0.36)]
    + [(0, -0.78, 0.86), (8, 0, 0)]
)
SEATED = np.array(
    [(0, -0.02, 0.98), (0, 0.32, 0.44)]
    + [(-0.165, -0.30, 0.09), (0.165, -0.30, 0.09), (-0.45, -0.16, 0.08), (0.45, -0.16, 0.08)]
    + [(0.05, 0.62, 0.24), (0.42, 0.70, 0.15), (0.76, 0.46, 0.17), (0.90, 0.12, 0.19), (0.88, -0.12, 0.25)]
    + [(0, -0.12, 1.43), (-3, 0, 0)]
)


def running(way):
    """A trot, by how far it has come: opposite legs swing together."""
    a = way / 1.9 * 2 * math.pi
    paws = []
    for x, y, late in ((-0.19, -0.42, 0), (0.19, -0.42, math.pi), (-0.2, 0.56, math.pi), (0.2, 0.56, 0)):
        paws.append((x, y - 0.36 * math.cos(a + late), 0.09 + 0.26 * max(0, math.sin(a + late))))
    up = 0.05 * math.cos(2 * a)
    return np.array(
        [(0, -0.36, 0.78 + up), (0, 0.50, 0.80 - up), *paws]
        + [(0, 0.80, 0.80 - up), (0, 1.06, 0.78), (0, 1.32, 0.80), (0, 1.56, 0.88 + up), (0, 1.76, 1.00 + up)]
        + [(0, -0.80, 1.16 + up), (4, 0, 0)]
    )


def gather(step, frames):
    """Yields each picture's number once its scene is set."""
    along = curve(ROUTE, np.linspace(0, 1, 600))
    way = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(along, axis=0), axis=1))])
    kinds = sheep(max(step, 0.02))

    def another():
        whole = bpy.data.objects.new("sheep", None)
        bpy.context.collection.objects.link(whole)
        for kind in kinds:
            part = kind.copy()
            part.parent = whole
            bpy.context.collection.objects.link(part)
        return whole

    flock, alone, face = [another() for _ in FLOCK], another(), head(step)
    for kind in kinds:
        bpy.data.objects.remove(kind)
    bpy.ops.mesh.primitive_plane_add(size=60)
    ground = bpy.context.object
    ground.is_shadow_catcher = True
    # It only takes shadows; it must not light the paws from below.
    ground.visible_diffuse = ground.visible_glossy = False
    bpy.ops.mesh.primitive_cylinder_add(radius=0.95, depth=0.004, vertices=128, location=(*ALONE[0], 0.004))
    mark = bpy.context.object
    # Its own light, so that it is exactly the page's canary.
    canary, shader = material("canary", "#000000", 1)
    shader.inputs["Emission Color"].default_value = (*linear("#FFD94A"), 1)
    shader.inputs["Emission Strength"].default_value = 1
    shader.inputs["Specular IOR Level"].default_value = 0
    mark.data.materials.append(canary)
    mine = None
    for n in frames:
        t = n / (FRAMES - 1)
        for i, (start, end, looks) in enumerate(FLOCK):
            begin = 0.10 + 0.045 * i
            u = ease(t, begin, 0.70)
            start, end = np.array(start), np.array(end)
            moving = 4 * u * (1 - u)
            at = start + (end - start) * u
            turn = between(47 * i, heading(end - start), ease(t, begin - 0.04, begin + 0.08))
            hop = abs(math.sin(u * np.linalg.norm(end - start) * 3.2 + i)) * 0.10 * min(1, 2 * moving)
            put(flock[i], (*at, hop), (0, 0, between(turn, looks, ease(t, 0.60, 0.74))))
        put(alone, (*ALONE[0], 0), (0, 0, between(110, ALONE[1], ease(t, 0.80, 0.92))))
        mark.hide_render = n < FRAMES - 1

        far = ease(t, 0.06, 0.40) * 0.32 + ease(t, 0.16, 0.80) * 0.68
        gone = far * way[-1]
        at = np.array([np.interp(gone, way, along[:, k]) for k in (0, 1)])
        ahead = np.array([np.interp(min(gone + 0.25, way[-1]), way, along[:, k]) for k in (0, 1)])
        behind = np.array([np.interp(max(gone - 0.25, 0), way, along[:, k]) for k in (0, 1)])
        sit, back = ease(t, 0.80, 0.93), ease(t, 0.72, 0.86)
        run = ease(t, 0.06, 0.14)
        stance = CROUCH + (running(gone) - CROUCH) * run
        stance = stance + (SEATED - stance) * ease(t, 0.75, 0.93)
        turn = between(between(75, heading(ahead - behind), run), 16, back)
        shape, white, low, high = on_paws(stance[0], stance[1], stance[2:6], [tuple(p) for p in stance[6:11]])
        if sit > 0:
            # The last of it is the very pose of the pictures.
            shape_b, white_b, low_b, high_b = sitting()
            shape, white = (
                (lambda p, f=f, g=g: f(p) * (1 - sit) + g(p) * sit) for f, g in ((shape, shape_b), (white, white_b))
            )
            low, high = np.minimum(low, low_b), np.maximum(high, high_b)
        if mine:
            bpy.data.meshes.remove(mine.data)
        mine = dressed(step, shape, white, low, high)
        put(mine, (*at, 0), (0, 0, turn))
        nod, tilt, _ = stance[12]
        look = between(turn, 0, ease(t, 0.84, 0.95))
        spot = Matrix.Rotation(math.radians(turn), 3, "Z") @ Vector(stance[11])
        spot = spot.lerp(Vector((0, -0.12, 1.43)), sit)
        put(face, Vector((*at, 0)) + spot, (nod, 9 * ease(t, 0.92, 1), look))
        near = ease(t, 0.55, 0.95)
        yield n, (0.1 * near - 0.1, 1.0 - 0.5 * near, 0.7 + 0.15 * near), 15.6 - 5.4 * near, 0.36 - 0.11 * near


# Each builds Moss and says where the camera looks, and from how far.
poses = {"resting": resting, "working": working, "asking": asking, "done": done, "stuck": stuck}


# Light and camera.


def lamp(name, at, look, size, power, colour, wide):
    """An area light, placed from the middle of the picture. `wide` moves it back without dimming it."""
    light = bpy.data.lights.new(name, "AREA")
    light.size, light.energy, light.color = size * wide, power * wide**2, linear(colour)
    # On open ground one light draws the shadows.
    light.use_shadow = wide == 1 or name == "key"
    thing = bpy.data.objects.new(name, light)
    thing.location = Vector(look) + Vector(at) * wide
    thing.rotation_euler = (Vector(look) - thing.location).to_track_quat("-Z", "Y").to_euler()
    bpy.context.collection.objects.link(thing)


def studio(a, look, far, rim=420, key=260, lens=82, up=0.08, wide=1):
    scene = bpy.context.scene
    world = bpy.data.worlds.new("world")
    world.use_nodes = True
    shade = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
    shade.inputs["Color"].default_value = (*linear("#DCE3EC"), 1)
    shade.inputs["Strength"].default_value = 0.3
    scene.world = world
    lamp("key", (-2.6, -3.6, 3.0), look, 2.2, key, "#FFF6EA", wide)
    lamp("fill", (3.4, -3.0, 0.4), look, 3.0, 60, "#E6EDFF", wide)
    # Two from behind draw the edge that a black dog needs on a dark page.
    lamp("rim left", (-3.0, 2.8, 1.4), look, 1.6, rim, "#DDE8FF", wide)
    lamp("rim right", (3.0, 2.8, 1.4), look, 1.6, rim, "#DDE8FF", wide)

    camera = bpy.data.cameras.new("camera")
    camera.lens = lens
    eye = bpy.data.objects.new("camera", camera)
    look, turn = Vector(look), math.radians(a.turn)
    eye.location = look + Matrix.Rotation(turn, 3, "Z") @ Vector((0, -far, up * far))
    eye.rotation_euler = (look - eye.location).to_track_quat("-Z", "Y").to_euler()
    bpy.context.collection.objects.link(eye)
    scene.camera = eye

    scene.render.engine = "CYCLES"
    scene.cycles.samples = a.samples
    scene.cycles.use_denoising = True
    # On the processor: a 4 GB card fails on pictures this large.
    scene.render.threads_mode, scene.render.threads = "FIXED", a.threads
    scene.render.film_transparent = True
    scene.view_settings.view_transform = "Standard"
    scene.render.resolution_x, scene.render.resolution_y = a.size, a.size * 9 // 16 if a.pose == "gather" else a.size
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("pose", choices=[*poses, "gather"])
    args.add_argument("folder")
    args.add_argument("--size", type=int, default=960)
    args.add_argument("--samples", type=int, default=64)
    args.add_argument("--turn", type=float, default=0, help="degrees the camera walks round")
    args.add_argument("--step", type=float, default=0.016, help="how fine the mesh is")
    args.add_argument("--threads", type=int, default=8)
    args.add_argument("--frames", type=int, nargs="+", default=range(FRAMES), help="which pictures of the gather")
    a = args.parse_args(sys.argv[sys.argv.index("--") + 1 :])
    for thing in list(bpy.data.objects):
        bpy.data.objects.remove(thing)
    folder = Path(a.folder).resolve()

    def render(name):
        bpy.context.scene.render.filepath = str(folder / name)
        bpy.ops.render.render(write_still=True)
        print("wrote", folder / name)

    if a.pose == "gather":
        for n, look, far, up in gather(a.step, a.frames):
            for old in [o for o in bpy.data.objects if o.type in ("LIGHT", "CAMERA")]:
                bpy.data.objects.remove(old)
            studio(a, look, far, rim=210, key=150, lens=50, up=up, wide=3.5)
            render(f"gather-{n:02}.png")
    else:
        studio(a, *poses[a.pose](a.step))
        render(f"{a.pose}{f'_{a.turn:g}' if a.turn else ''}.png")
