"""Generate an editable concept layout. Values are envelopes in millimetres."""
import traceback

import adsk.core
import adsk.fusion

# Body name, lower corner (x, y, z), envelope (width, depth, height).
PARTS = [
    ("Foundation envelope", (-200, -200, 0), (400, 400, 100)),
    ("Station mast envelope", (-35, -35, 100), (70, 70, 2350)),
    ("Enclosure", (-175, 40, 1250), (350, 230, 450)),
    ("Electronics backplate", (-150, 48, 1275), (300, 8, 400)),
    ("Battery clearance", (-120, 85, 1265), (240, 140, 130)),
    ("Camera bracket", (-55, -225, 1925), (110, 190, 30)),
    ("Camera housing", (-60, -320, 1955), (120, 100, 95)),
    ("Solar bracket", (-200, -200, 2350), (400, 400, 80)),
    ("Panel envelope", (-350, -300, 2430), (700, 600, 35)),
    ("Level sensor arm", (32, -30, 1050), (275, 60, 25)),
    ("Level sensor envelope", (250, -30, 990), (50, 60, 60)),
    ("Wet probe holder", (33, 45, 310), (200, 75, 22)),
    ("Probe and cable access", (188, 49, 110), (42, 68, 200)),
    ("Conduit route back to enclosure", (45, 35, 320), (30, 30, 930)),
]


def add_envelope(component, name, origin, size):
    # The Fusion API's internal length unit is centimetres.
    x, y, z = (value / 10 for value in origin)
    width, depth, height = (value / 10 for value in size)
    planes = component.constructionPlanes
    location = planes.createInput()
    location.setByOffset(component.xYConstructionPlane, adsk.core.ValueInput.createByReal(z))
    plane = planes.add(location)
    plane.isLightBulbOn = False
    sketch = component.sketches.add(plane)
    sketch.name = name + " footprint"
    point = adsk.core.Point3D.create
    sketch.sketchCurves.sketchLines.addTwoPointRectangle(point(x, y, 0), point(x + width, y + depth, 0))
    extrusion = component.features.extrudeFeatures.addSimple(
        sketch.profiles.item(0), adsk.core.ValueInput.createByReal(height),
        adsk.fusion.FeatureOperations.NewBodyFeatureOperation,
    )
    extrusion.name = name
    extrusion.bodies.item(0).name = name
    sketch.isLightBulbOn = False


def run(_context):
    app = adsk.core.Application.get()
    try:
        app.documents.add(adsk.core.DocumentTypes.FusionDesignDocumentType)
        design = adsk.fusion.Design.cast(app.activeProduct)
        design.rootComponent.name = "Tawsan Mangrove Forest Ecopark - station concept"
        for part in PARTS:
            add_envelope(design.rootComponent, *part)
        app.activeViewport.fit()
    except Exception:
        app.userInterface.messageBox(traceback.format_exc())
