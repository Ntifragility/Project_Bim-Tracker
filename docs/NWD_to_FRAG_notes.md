# Opening .NWD files and converting them to .frag

*Notes from a conversation on 13 December 2026*

## Questions

1. How hard is it to turn a `.nwd` file into a `.frac` one?
2. Or at least, can a `.nwd` file be opened in non-Autodesk software?

**Assumption:** no BIM format called ".frac" turned up in the search, so this means **`.frag`** (That Open Fragments).

## Short answer

Opening a `.nwd` outside Autodesk is doable. Turning it into `.frag` reliably and for free is moderately hard, and it may fail on a particular file. NWD is a closed, proprietary format, so non-Autodesk tools rely on reverse engineering or a licensed SDK.

## Options

| Route | Difficulty | Cost | The catch |
|---|---|---|---|
| NwcIO → IFC → .frag | Medium (command line) | Free | Very new and can fail |
| Navisworks Manage/Simulate + .frag plugin | Easy to medium | Autodesk license or trial | Needs Autodesk, and the plugin must be built |
| ODA BimNv SDK | Hard (C++ development) | Paid, 60-day trial | You write the converter |

## 1. Free route: NwcIO

NwcIO is an MIT-licensed tool that reads `.nwc`, `.nwd` and `.nwf` files without Navisworks. With the .NET SDK installed:

```sh
dotnet tool install --global NwcIO.Cli
nwcio model.nwd model.ifc --ifc-schema IFC4
```

Then convert the IFC to `.frag` with That Open's IFC importer.

To only view the model, export GLB instead and open it in Blender or an online 3D viewer:

```sh
nwcio model.nwd model.glb
```

**Limitations**

- It is a preview release.
- Its IFC and GLB exporters are frozen (bug fixes only).
- A recent bug report lists 13 real-world NWD/NWC files that failed to open in version 0.19.0.
- It was not tested in this conversation. Colors or some geometry may come through wrong.

## 2. Autodesk route: direct .frag plugin

A community plugin writes `.frag` directly from Revit and Navisworks, with no IFC round-trip. It runs inside Navisworks Manage or Simulate. As far as I know, it does not work in the free Freedom viewer.

## 3. Building a product: ODA BimNv SDK

This is the serious non-Autodesk library for NWD files. Licensing requires ODA membership at Sustaining level or higher.

## Recommendation

1. Try NwcIO first, since it takes only a few minutes.
2. If it fails, ask the model's author for an IFC export from the original design files, or use the Navisworks plugin.

## Sources

- [NwcIO.Scene on NuGet](https://www.nuget.org/packages/NwcIO.Scene)
- [NwcIO bug report #310](https://github.com/IOExtend/NwcIO/issues/310)
- [Fragments exporters for Revit and Navisworks](https://github.com/michael031288/fragments-plugin-revit)
- [ODA BimNv SDK](https://www.opendesign.com/node/3541)
- [ODA BimNv product page](https://www.opendesign.com/products/bimnv.md)
