Pump Data — Windows x64 portable app (formerly Pumped Desk and RouteDesk)

Extract this entire folder, then open PumpData.exe.
Do not run the app from inside the ZIP archive.
An unsigned-app warning may appear because this package is not code-signed.

Auto-trace update
The original PDF filled-track graph remains the first choice, preserving straight lines and previously working traces. PDF fallback layers handle smooth and coarsely drawn curves; a stricter topology check can replace a much longer route when it finds a substantially shorter connection. Previous waypoints are re-snapped close to their existing track, and curve graphs permit sharper intentional turns than the original straight-route graph.

Pump Data also opens ASCII DXF layouts. Auto trace uses native LINE, ARC, CIRCLE, LWPOLYLINE/POLYLINE bulges, SPLINE, and ELLIPSE geometry, normalizes drawing units for routing, and keeps CAD entities connected by their endpoints to avoid treating unrelated crossings as junctions. DXF layouts can be opened one at a time alongside the PDF to compare route behavior. Binary DXF is not supported; save/export as ASCII DXF.

The supplied PNKD station layout is included at:
resources\app\dist\demo\PNKD-station-layout-test.pdf
Open the PDF or an ASCII DXF in Pump Data and use Auto trace by clicking waypoints on the route. If a long curved loop has no direct connection, add a waypoint on the curve to guide the trace. Shift+click remains available for manual straight points.
