"""Moss, Shepley's border collie, built from code: the logo (src/app/icon.svg) in 3D.

blender -b --factory-startup -P art/moss.py -- <pose> <folder> [--size 960] [--turn 0]

Every shape is a signed distance field: rounded parts that melt into each other,
turned into a mesh. Moss faces -Y, Z is up, and the ground is z = 0.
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


def path(knots, radii):
    """A thick line through the knots, such as a tail."""
    t = np.linspace(0, 1, 28)
    at, thick = curve(knots, t), curve(radii, t)
    return melt(*[limb(at[i], at[i + 1], thick[i], thick[i + 1]) for i in range(len(t) - 1)], k=0.03)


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


def head(step):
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


def sitting(step):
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
    body = meshed(
        "body", shape, (-0.8, -0.65, -0.05), (1.1, 1.0, 1.55), step, either(melt(chest, socks, k=0.09), toes, tip)
    )
    body.data.materials.append(coat_material())
    return body


def asking(step):
    # The body a little to one side, the face straight at you.
    sitting(step).rotation_euler.z = math.radians(16)
    h = head(step)
    # Up a little and to one side: it wants to know.
    h.matrix_world = Matrix.Translation((0, -0.12, 1.43)) @ Euler(
        (math.radians(-3), math.radians(9), math.radians(0))
    ).to_matrix().to_4x4()


poses = {"asking": asking}


# Light and camera.


def lamp(name, at, to, size, power, colour="#FFFFFF"):
    light = bpy.data.lights.new(name, "AREA")
    light.size, light.energy, light.color = size, power, linear(colour)
    thing = bpy.data.objects.new(name, light)
    thing.location = at
    thing.rotation_euler = (Vector(to) - Vector(at)).to_track_quat("-Z", "Y").to_euler()
    bpy.context.collection.objects.link(thing)


def studio(a):
    scene = bpy.context.scene
    world = bpy.data.worlds.new("world")
    world.use_nodes = True
    shade = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
    shade.inputs["Color"].default_value = (*linear("#DCE3EC"), 1)
    shade.inputs["Strength"].default_value = 0.3
    scene.world = world
    lamp("key", (-2.6, -3.6, 4.2), (0, 0, 1), 2.2, 260, "#FFF6EA")
    lamp("fill", (3.4, -3.0, 1.6), (0, 0, 1), 3.0, 60, "#E6EDFF")
    # Two from behind draw the edge that a black dog needs on a dark page.
    lamp("rim left", (-3.0, 2.8, 2.6), (0, 0, 1.2), 1.6, 420, "#DDE8FF")
    lamp("rim right", (3.0, 2.8, 2.6), (0, 0, 1.2), 1.6, 420, "#DDE8FF")

    camera = bpy.data.cameras.new("camera")
    camera.lens = 82
    eye = bpy.data.objects.new("camera", camera)
    look = Vector((0.08, 0.05, 1.18))
    turn = math.radians(a.turn)
    eye.location = look + Matrix.Rotation(turn, 3, "Z") @ Vector((0, -6.4, 0.5))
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
    scene.render.resolution_x = scene.render.resolution_y = a.size
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("pose", choices=poses)
    args.add_argument("folder")
    args.add_argument("--size", type=int, default=960)
    args.add_argument("--samples", type=int, default=64)
    args.add_argument("--turn", type=float, default=0, help="degrees the camera walks round")
    args.add_argument("--step", type=float, default=0.016, help="how fine the mesh is")
    args.add_argument("--threads", type=int, default=8)
    a = args.parse_args(sys.argv[sys.argv.index("--") + 1 :])
    for thing in list(bpy.data.objects):
        bpy.data.objects.remove(thing)
    poses[a.pose](a.step)
    studio(a)
    out = Path(a.folder).resolve() / f"{a.pose}{f'_{a.turn:g}' if a.turn else ''}.png"
    bpy.context.scene.render.filepath = str(out)
    bpy.ops.render.render(write_still=True)
    print("wrote", out)
