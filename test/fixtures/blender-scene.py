import bpy
import sys
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1 :]
out_dir, frame_start, frame_end = argv[0], int(argv[1]), int(argv[2])

scene = bpy.context.scene
scene.render.engine = "BLENDER_WORKBENCH"
scene.render.resolution_x = 640
scene.render.resolution_y = 360
scene.render.fps = 30
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGB"
scene.render.filepath = out_dir + "/f"
scene.frame_start = frame_start
scene.frame_end = frame_end

scene.render.film_transparent = False
bpy.ops.render.render(animation=True)
