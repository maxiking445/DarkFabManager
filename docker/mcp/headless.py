"""Runs the blender-mcp addon in `blender --background`.

The addon hands every command to Blender's main thread through bpy.app.timers, which never fire in background mode.
This script gives the addon a bpy whose timers feed a queue, and drains that queue on the main thread.
"""
import importlib.util
import os
import queue
import sys

import bpy

commands = queue.Queue()


class Proxy:
    def __init__(self, target, **overrides):
        self._target = target
        self.__dict__.update(overrides)

    def __getattr__(self, name):
        return getattr(self._target, name)


spec = importlib.util.spec_from_file_location(
    "blendermcp_addon", os.path.join(os.path.dirname(os.path.abspath(__file__)), "addon.py"))
addon = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = addon
spec.loader.exec_module(addon)
addon.register()

timers = Proxy(bpy.app.timers, register=lambda function, **_: commands.put(function))
addon.bpy = Proxy(bpy, app=Proxy(bpy.app, timers=timers))

server = addon.BlenderMCPServer(host="127.0.0.1", port=9876)
server.start()
if not server.running:
    sys.exit(1)

while server.running:
    try:
        commands.get()()
    except Exception as error:  # One failing command must not end the process.
        print(f"Command failed: {error}", file=sys.stderr)
