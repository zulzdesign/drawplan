// exporter.js - Zero-dependency 1:1 Scale DXF Exporter

const RoomExporter = (() => {
    // DXF $INSUNITS codes: 1 = Inches, 2 = Feet, 5 = Centimeters, 6 = Meters
    const DXF_UNIT_CODES = {
        in: 1,
        ft: 2,
        cm: 5,
        m: 6
    };

    function pxToSelectedUnit(px, pixelsPerMeter, targetUnit) {
        const meters = px / pixelsPerMeter;
        if (targetUnit === 'cm') return meters * 100;
        if (targetUnit === 'ft') return meters * 3.28084;
        if (targetUnit === 'in') return meters * 39.3701;
        return meters;
    }

    function addLine(lines, layer, x1, y1, x2, y2) {
        lines.push(
            '0', 'LINE',
            '8', layer,
            '10', x1.toFixed(4),
            '20', y1.toFixed(4),
            '30', '0.0',
            '11', x2.toFixed(4),
            '21', y2.toFixed(4),
            '31', '0.0'
        );
    }

    function addCircle(lines, layer, cx, cy, radius) {
        lines.push(
            '0', 'CIRCLE',
            '8', layer,
            '10', cx.toFixed(4),
            '20', cy.toFixed(4),
            '30', '0.0',
            '40', radius.toFixed(4)
        );
    }

    function addText(lines, layer, x, y, height, text, angleDeg = 0) {
        lines.push(
            '0', 'TEXT',
            '8', layer,
            '10', x.toFixed(4),
            '20', y.toFixed(4),
            '30', '0.0',
            '40', height.toFixed(4),
            '1', text,
            '50', angleDeg.toFixed(2),
            '72', '1', // Horizontal center
            '11', x.toFixed(4),
            '21', y.toFixed(4),
            '31', '0.0'
        );
    }

    function buildDXF({ vertices, openings, structures, internalWalls = [], radialLines = [], annotations = [], pixelsPerMeter, unit }) {
        if (!vertices || vertices.length < 3) return null;

        // Anchor origin (0,0) to vertex[0] and flip Y-axis for standard CAD orientation (+Y up)
        const origin = vertices[0];
        const toCadX = (pxX) => pxToSelectedUnit(pxX - origin.x, pixelsPerMeter, unit);
        const toCadY = (pxY) => pxToSelectedUnit(-(pxY - origin.y), pixelsPerMeter, unit);
        const lenToCad = (meters) => {
            if (unit === 'cm') return meters * 100;
            if (unit === 'ft') return meters * 3.28084;
            if (unit === 'in') return meters * 39.3701;
            return meters;
        };

        const textHeight = lenToCad(0.18); // ~18cm tall readable CAD labels
        const insUnits = DXF_UNIT_CODES[unit] || 6;

        const dxf = [
            // Minimal R12/2000 compatible Header with $INSUNITS
            '0', 'SECTION',
            '2', 'HEADER',
            '9', '$ACADVER',
            '1', 'AC1009',
            '9', '$INSUNITS',
            '70', String(insUnits),
            '0', 'ENDSEC',

            // Layers Table
            '0', 'SECTION',
            '2', 'TABLES',
            '0', 'TABLE',
            '2', 'LAYER',
            '70', '5',
            '0', 'LAYER', '2', 'WALLS', '70', '0', '62', '7', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'OPENINGS', '70', '0', '62', '3', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'STRUCTURES', '70', '0', '62', '1', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'DIMENSIONS', '70', '0', '62', '2', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'ANNOTATIONS', '70', '0', '62', '5', '6', 'CONTINUOUS',
            '0', 'ENDTAB',
            '0', 'ENDSEC',

            // Entities Section
            '0', 'SECTION',
            '2', 'ENTITIES'
        ];

        const n = vertices.length;

        // 1. Outer Walls & Wall Length Labels
        for (let i = 0; i < n; i++) {
            const a = vertices[i];
            const b = vertices[(i + 1) % n];

            const x1 = toCadX(a.x), y1 = toCadY(a.y);
            const x2 = toCadX(b.x), y2 = toCadY(b.y);

            addLine(dxf, 'WALLS', x1, y1, x2, y2);

            // Wall dimension text at midpoint
            const midX = (x1 + x2) / 2;
            const midY = (y1 + y2) / 2;
            const wallLenCad = Math.hypot(x2 - x1, y2 - y1);
            let angleDeg = Math.atan2(y2 - y1, x2 - x1) * (180 / Math.PI);
            if (angleDeg > 90 || angleDeg < -90) angleDeg += 180; // Keep text upright

            const label = unit === 'cm' || unit === 'in'
                ? `${Math.round(wallLenCad)} ${unit}`
                : `${wallLenCad.toFixed(2)} ${unit}`;

            addText(dxf, 'DIMENSIONS', midX, midY + textHeight * 0.6, textHeight, label, angleDeg);
        }

        // 2. Openings (Doors, Windows, Sliding, Wall Openings)
        for (const op of openings) {
            const a = vertices[op.wallIdx];
            const b = vertices[(op.wallIdx + 1) % n];
            if (!a || !b) continue;

            const wallLenPx = Math.hypot(b.x - a.x, b.y - a.y) || 1;
            const halfSpanT = ((op.widthMeters * pixelsPerMeter) / 2) / wallLenPx;
            const t1 = Math.max(0, op.t - halfSpanT);
            const t2 = Math.min(1, op.t + halfSpanT);

            const p1x = toCadX(a.x + (b.x - a.x) * t1);
            const p1y = toCadY(a.y + (b.y - a.y) * t1);
            const p2x = toCadX(a.x + (b.x - a.x) * t2);
            const p2y = toCadY(a.y + (b.y - a.y) * t2);

            addLine(dxf, 'OPENINGS', p1x, p1y, p2x, p2y);

            // Draw door swing leaf line for swing doors
            if (op.type === 'door') {
                const dx = p2x - p1x;
                const dy = p2y - p1y;
                const perpX = -dy;
                const perpY = dx;
                const dir = (op.flip < 2) ? 1 : -1;
                const hingeX = (op.flip % 2 === 0) ? p1x : p2x;
                const hingeY = (op.flip % 2 === 0) ? p1y : p2y;

                addLine(dxf, 'OPENINGS', hingeX, hingeY, hingeX + perpX * dir, hingeY + perpY * dir);
            }
        }

        // 3. Internal Columns & Standalone Walls (Closed 4-edge CAD outlines)
        for (const st of structures) {
            if (st.kind === 'circle') {
                addCircle(dxf, 'STRUCTURES', toCadX(st.x), toCadY(st.y), lenToCad(st.diameterM / 2));
                continue;
            }
            const hw = (st.widthM * pixelsPerMeter) / 2;
            const hd = (st.depthM * pixelsPerMeter) / 2;
            const cos = Math.cos(st.angle);
            const sin = Math.sin(st.angle);

            const local = [
                { x: -hw, y: -hd },
                { x: hw, y: -hd },
                { x: hw, y: hd },
                { x: -hw, y: hd }
            ];

            const cadCorners = local.map(c => ({
                x: toCadX(st.x + c.x * cos - c.y * sin),
                y: toCadY(st.y + c.x * sin + c.y * cos)
            }));

            for (let k = 0; k < 4; k++) {
                const c1 = cadCorners[k];
                const c2 = cadCorners[(k + 1) % 4];
                addLine(dxf, 'STRUCTURES', c1.x, c1.y, c2.x, c2.y);
            }
        }

        // 4. Endpoint-Adjustable Internal Walls
        for (const iw of internalWalls) {
            const x1 = toCadX(iw.p1.x), y1 = toCadY(iw.p1.y);
            const x2 = toCadX(iw.p2.x), y2 = toCadY(iw.p2.y);
            addLine(dxf, 'WALLS', x1, y1, x2, y2);

            const midX = (x1 + x2) / 2;
            const midY = (y1 + y2) / 2;
            const lenCad = Math.hypot(x2 - x1, y2 - y1);
            let angleDeg = Math.atan2(y2 - y1, x2 - x1) * (180 / Math.PI);
            if (angleDeg > 90 || angleDeg < -90) angleDeg += 180;
            const label = unit === 'cm' || unit === 'in' ? `${Math.round(lenCad)} ${unit}` : `${lenCad.toFixed(2)} ${unit}`;
            addText(dxf, 'DIMENSIONS', midX, midY + textHeight * 0.6, textHeight * 0.85, label, angleDeg);
        }

        // 5. Radial Distance Measurements (Center + Perimeter Circle + Radius Line)
        for (const rl of radialLines) {
            const cx = toCadX(rl.p1.x), cy = toCadY(rl.p1.y);
            const px = toCadX(rl.p2.x), py = toCadY(rl.p2.y);
            const rCad = Math.hypot(px - cx, py - cy);
            if (rCad > 0) {
                addCircle(dxf, 'DIMENSIONS', cx, cy, rCad);
                addLine(dxf, 'DIMENSIONS', cx, cy, px, py);
                const label = unit === 'cm' || unit === 'in' ? `R ${Math.round(rCad)} ${unit}` : `R ${rCad.toFixed(2)} ${unit}`;
                addText(dxf, 'DIMENSIONS', (cx + px) / 2, (cy + py) / 2 + textHeight * 0.5, textHeight * 0.85, label, 0);
            }
        }

        // 6. Survey Annotations
        annotations.forEach((ann, idx) => {
            const noteText = `[${idx + 1}] ${ann.text || ''}`.trim();
            addText(dxf, 'ANNOTATIONS', toCadX(ann.x), toCadY(ann.y), textHeight * 0.9, noteText, 0);
        });


        dxf.push('0', 'ENDSEC', '0', 'EOF');
        return dxf.join('\r\n');
    }

    function downloadDXF(state, filename = 'room-plan.dxf') {
        const content = buildDXF(state);
        if (!content) return;

        const blob = new Blob([content], { type: 'application/dxf' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    function formatMetricOrImperial(meters, targetUnit) {
        if (targetUnit === 'cm') return `${Math.round(meters * 100)} cm`;
        if (targetUnit === 'ft') return `${(meters * 3.28084).toFixed(2)} ft`;
        if (targetUnit === 'in') return `${Math.round(meters * 39.3701)} in`;
        return `${meters.toFixed(2)} m`;
    }

    function formatAreaLabel(sqMeters, targetUnit) {
        if (targetUnit === 'cm') return `${Math.round(sqMeters * 10000)} cm²`;
        if (targetUnit === 'ft') return `${(sqMeters * 10.7639).toFixed(2)} ft²`;
        if (targetUnit === 'in') return `${Math.round(sqMeters * 1550.0031)} in²`;
        return `${sqMeters.toFixed(2)} m²`;
    }

    //get structure pdf
    function getExportStructureCorners(st, pixelsPerMeter) {
        if (st.kind === 'circle') {
            const r = (st.diameterM * pixelsPerMeter) / 2;
            const pts = [];
            for (let k = 0; k < 16; k++) {
                const theta = (k / 16) * Math.PI * 2;
                pts.push({ x: st.x + Math.cos(theta) * r, y: st.y + Math.sin(theta) * r });
            }
            return pts;
        }
        const hw = (st.widthM * pixelsPerMeter) / 2;
        const hd = (st.depthM * pixelsPerMeter) / 2;
        const cos = Math.cos(st.angle);
        const sin = Math.sin(st.angle);

        return [
            { x: -hw, y: -hd },
            { x: hw, y: -hd },
            { x: hw, y: hd },
            { x: -hw, y: hd }
        ].map(c => ({
            x: st.x + c.x * cos - c.y * sin,
            y: st.y + c.x * sin + c.y * cos
        }));
    }

    function computeStructureOffsets(st, vertices, pixelsPerMeter) {
        const n = vertices.length;
        if (n < 3) return [];

        const corners = getExportStructureCorners(st, pixelsPerMeter);
        const candidates = [];

        for (let i = 0; i < n; i++) {
            const a = vertices[i];
            const b = vertices[(i + 1) % n];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const wallLen = Math.hypot(dx, dy);
            if (wallLen < 1) continue;

            const ux = dx / wallLen;
            const uy = dy / wallLen;
            const nx = -uy;
            const ny = ux;

            const centerProj = ((st.x - a.x) * ux + (st.y - a.y) * uy) / wallLen;
            if (centerProj < 0 || centerProj > 1) continue;

            const centerSignedDist = (st.x - a.x) * nx + (st.y - a.y) * ny;
            const sideSign = centerSignedDist >= 0 ? 1 : -1;

            let minCornerDist = Infinity;
            for (const c of corners) {
                const d = ((c.x - a.x) * nx + (c.y - a.y) * ny) * sideSign;
                if (d < minCornerDist) minCornerDist = d;
            }

            if (minCornerDist <= 0.5) continue;

            const closestCorners = corners.filter(c => {
                const d = ((c.x - a.x) * nx + (c.y - a.y) * ny) * sideSign;
                return Math.abs(d - minCornerDist) < 1.5;
            });

            const startPt = {
                x: closestCorners.reduce((sum, c) => sum + c.x, 0) / closestCorners.length,
                y: closestCorners.reduce((sum, c) => sum + c.y, 0) / closestCorners.length
            };

            const endPt = {
                x: startPt.x - nx * sideSign * minCornerDist,
                y: startPt.y - ny * sideSign * minCornerDist
            };

            candidates.push({
                start: startPt,
                end: endPt,
                distM: minCornerDist / pixelsPerMeter,
                ux,
                uy,
                nx: nx * sideSign,
                ny: ny * sideSign
            });
        }

        candidates.sort((a, b) => a.distM - b.distM);
        const active = [];
        for (const cand of candidates) {
            const isParallel = active.some(
                ex => Math.abs(ex.nx * cand.nx + ex.ny * cand.ny) > 0.85
            );
            if (!isParallel) active.push(cand);
            if (active.length === 2) break;
        }
        return active;
    }


    function downloadPDF(state, filename = 'room-plan-scaled.pdf') {
        const { vertices, openings, structures, pixelsPerMeter, unit,
            internalWalls = [], radialLines = [], annotations = []
        } = state;

        if (!vertices || vertices.length < 3 || !window.jspdf) return;

        // 1. Convert vertices to real-world meters & compute bounding box
        const ptsM = vertices.map(v => ({
            x: v.x / pixelsPerMeter,
            y: v.y / pixelsPerMeter
        }));

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const p of ptsM) {
            if (p.x < minX) minX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.x > maxX) maxX = p.x;
            if (p.y > maxY) maxY = p.y;
        }
        const roomW_M = Math.max(maxX - minX, 0.1);
        const roomH_M = Math.max(maxY - minY, 0.1);

        // 2. Choose Portrait vs Landscape A4 automatically
        const isLandscape = roomW_M > roomH_M;
        const pageW = isLandscape ? 297 : 210; // mm
        const pageH = isLandscape ? 210 : 297; // mm
        const margin = 18; // mm
        const titleBlockH = 26; // mm reserved at bottom
        const availW = pageW - margin * 2;
        const availH = pageH - margin * 2 - titleBlockH;

        // 3. Pick largest true architectural scale (1:S => 1m = 1000/S mm on paper)
        const standardScales = new Array(20, 25, 50, 100, 200, 500);
        let chosenScale = 500;
        for (const s of standardScales) {
            const mmPerM = 1000 / s;
            if (roomW_M * mmPerM <= availW && roomH_M * mmPerM <= availH) {
                chosenScale = s;
                break;
            }
        }

        const mmPerMeter = 1000 / chosenScale;
        const drawnW = roomW_M * mmPerMeter;
        const drawnH = roomH_M * mmPerMeter;

        // Center room in the printable drawing frame
        const offsetX = margin + (availW - drawnW) / 2;
        const offsetY = margin + (availH - drawnH) / 2;

        const toPdfX = (pxX) => offsetX + (pxX / pixelsPerMeter - minX) * mmPerMeter;
        const toPdfY = (pxY) => offsetY + (pxY / pixelsPerMeter - minY) * mmPerMeter;

        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({
            orientation: isLandscape ? 'landscape' : 'portrait',
            unit: 'mm',
            format: 'a4'
        });

        // 4. Outer Architectural Border & Title Block
        doc.setDrawColor(15, 23, 42);
        doc.setLineWidth(0.4);
        doc.rect(10, 10, pageW - 20, pageH - 20);
        doc.line(10, pageH - 10 - titleBlockH, pageW - 10, pageH - 10 - titleBlockH);

        // 5. Light Floor Fill
        const n = vertices.length;
        doc.setFillColor(241, 245, 249);
        const polyLines = [];
        for (let i = 0; i < n; i++) {
            const curr = vertices[i];
            const next = vertices[(i + 1) % n];
            polyLines.push([toPdfX(next.x) - toPdfX(curr.x), toPdfY(next.y) - toPdfY(curr.y)]);
        }
        doc.lines(polyLines, toPdfX(vertices[0].x), toPdfY(vertices[0].y), [1, 1], 'F', true);

        // 6. Outer Walls & Dimension Labels
        let signedArea = 0;
        let perimM = 0;
        for (let i = 0; i < n; i++) {
            const p1 = ptsM[i];
            const p2 = ptsM[(i + 1) % n];
            signedArea += p1.x * p2.y - p2.x * p1.y;
            perimM += Math.hypot(p2.x - p1.x, p2.y - p1.y);
        }
        const sign = signedArea >= 0 ? 1 : -1;

        doc.setDrawColor(15, 23, 42);
        doc.setLineWidth(0.8);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(30, 41, 59);

        for (let i = 0; i < n; i++) {
            const a = vertices[i];
            const b = vertices[(i + 1) % n];
            const x1 = toPdfX(a.x), y1 = toPdfY(a.y);
            const x2 = toPdfX(b.x), y2 = toPdfY(b.y);

            doc.line(x1, y1, x2, y2);

            const dx = x2 - x1;
            const dy = y2 - y1;
            const segMm = Math.hypot(dx, dy) || 1;
            const outX = (dy / segMm) * sign;
            const outY = (-dx / segMm) * sign;

            const wallLenM = Math.hypot(b.x - a.x, b.y - a.y) / pixelsPerMeter;
            const label = formatMetricOrImperial(wallLenM, unit);
            const lx = (x1 + x2) / 2 + outX * 4.5;
            const ly = (y1 + y2) / 2 + outY * 4.5;

            doc.text(label, lx, ly, { align: 'center', baseline: 'middle' });
        }

        // 7. Openings (Doors, Windows, Sliding)
        for (const op of openings) {
            const a = vertices[op.wallIdx];
            const b = vertices[(op.wallIdx + 1) % n];
            if (!a || !b) continue;

            const wallLenPx = Math.hypot(b.x - a.x, b.y - a.y) || 1;
            const halfSpanT = ((op.widthMeters * pixelsPerMeter) / 2) / wallLenPx;
            const t1 = Math.max(0, op.t - halfSpanT);
            const t2 = Math.min(1, op.t + halfSpanT);

            const x1 = toPdfX(a.x + (b.x - a.x) * t1);
            const y1 = toPdfY(a.y + (b.y - a.y) * t1);
            const x2 = toPdfX(a.x + (b.x - a.x) * t2);
            const y2 = toPdfY(a.y + (b.y - a.y) * t2);

            // White wall break
            doc.setDrawColor(255, 255, 255);
            doc.setLineWidth(1.2);
            doc.line(x1, y1, x2, y2);

            // Opening symbol
            doc.setDrawColor(2, 132, 199);
            doc.setLineWidth(0.45);
            doc.line(x1, y1, x2, y2);

            if (op.type === 'door') {
                const dx = x2 - x1;
                const dy = y2 - y1;
                const dir = (op.flip < 2) ? 1 : -1;
                const hx = (op.flip % 2 === 0) ? x1 : x2;
                const hy = (op.flip % 2 === 0) ? y1 : y2;
                doc.setDrawColor(217, 119, 6);
                doc.line(hx, hy, hx - dy * dir, hy + dx * dir);
            }
        }

        // 8. Internal Columns & Standalone Walls
        doc.setFillColor(30, 41, 59);
        doc.setDrawColor(15, 23, 42);
        doc.setLineWidth(0.3);

        for (const st of structures) {
            if (st.kind === 'circle') {
                const rMm = (st.diameterM / 2) * mmPerMeter;
                doc.circle(toPdfX(st.x), toPdfY(st.y), rMm, 'FD');
                continue;
            }
            const hw = (st.widthM * pixelsPerMeter) / 2;
            const hd = (st.depthM * pixelsPerMeter) / 2;
            const cos = Math.cos(st.angle);
            const sin = Math.sin(st.angle);

            const corners = [
                { x: -hw, y: -hd },
                { x: hw, y: -hd },
                { x: hw, y: hd },
                { x: -hw, y: hd }
            ].map(c => ({
                x: toPdfX(st.x + c.x * cos - c.y * sin),
                y: toPdfY(st.y + c.x * sin + c.y * cos)
            }));

            const segs = [];
            for (let k = 0; k < 4; k++) {
                const c1 = corners[k];
                const c2 = corners[(k + 1) % 4];
                segs.push([c2.x - c1.x, c2.y - c1.y]);
            }
            doc.lines(segs, corners[0].x, corners[0].y, [1, 1], 'FD', true);
        }

        // 8.5 Dashed Perpendicular Wall-Offset Lines for Structures
        for (const st of structures) {
            const offsets = computeStructureOffsets(st, vertices, pixelsPerMeter);
            for (const line of offsets) {
                const x1 = toPdfX(line.start.x), y1 = toPdfY(line.start.y);
                const x2 = toPdfX(line.end.x), y2 = toPdfY(line.end.y);

                doc.setDrawColor(217, 119, 6);
                doc.setLineWidth(0.35);
                if (doc.setLineDashPattern) doc.setLineDashPattern([1.5, 1.5], 0);
                doc.line(x1, y1, x2, y2);
                if (doc.setLineDashPattern) doc.setLineDashPattern([], 0);

                // Perpendicular end tick at the wall
                const tick = 1.5;
                doc.line(x2 - line.ux * tick, y2 - line.uy * tick, x2 + line.ux * tick, y2 + line.uy * tick);

                // Amber dimension pill
                const label = formatMetricOrImperial(line.distM, unit);
                const mx = (x1 + x2) / 2;
                const my = (y1 + y2) / 2;
                doc.setFont('helvetica', 'bold');
                doc.setFontSize(7);
                const tw = doc.getTextWidth(label) + 2.5;
                const bh = 3.8;

                doc.setFillColor(255, 251, 235);
                doc.setDrawColor(245, 158, 11);
                doc.setLineWidth(0.25);
                doc.rect(mx - tw / 2, my - bh / 2, tw, bh, 'FD');

                doc.setTextColor(180, 83, 9);
                doc.text(label, mx, my, { align: 'center', baseline: 'middle' });
            }
        }
        // 8.6 Internal Walls
        doc.setDrawColor(51, 65, 85);
        doc.setLineWidth(0.65);
        for (const iw of internalWalls) {
            const x1 = toPdfX(iw.p1.x), y1 = toPdfY(iw.p1.y);
            const x2 = toPdfX(iw.p2.x), y2 = toPdfY(iw.p2.y);
            doc.line(x1, y1, x2, y2);

            const lenM = Math.hypot(iw.p2.x - iw.p1.x, iw.p2.y - iw.p1.y) / pixelsPerMeter;
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(7.5);
            doc.setTextColor(51, 65, 85);
            doc.text(formatMetricOrImperial(lenM, unit), (x1 + x2) / 2, (y1 + y2) / 2 - 2, { align: 'center' });
        }

        // 8.7 Radial Distance Circles
        for (const rl of radialLines) {
            const cx = toPdfX(rl.p1.x), cy = toPdfY(rl.p1.y);
            const px = toPdfX(rl.p2.x), py = toPdfY(rl.p2.y);
            const rMm = Math.hypot(px - cx, py - cy);
            if (rMm <= 0.2) continue;

            doc.setDrawColor(13, 148, 136);
            doc.setLineWidth(0.35);
            if (doc.setLineDashPattern) doc.setLineDashPattern([1.2, 1.5], 0);
            doc.circle(cx, cy, rMm, 'S');
            doc.line(cx, cy, px, py);
            if (doc.setLineDashPattern) doc.setLineDashPattern([], 0);

            const rM = Math.hypot(rl.p2.x - rl.p1.x, rl.p2.y - rl.p1.y) / pixelsPerMeter;
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(7);
            doc.setTextColor(15, 118, 110);
            doc.text(`R ${formatMetricOrImperial(rM, unit)}`, (cx + px) / 2, (cy + py) / 2 - 1.5, { align: 'center' });
        }

        // 8.8 Survey Annotations
        annotations.forEach((ann, idx) => {
            const ax = toPdfX(ann.x), ay = toPdfY(ann.y);
            doc.setFillColor(124, 58, 237);
            doc.circle(ax, ay, 2.2, 'F');
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(6.5);
            doc.setTextColor(255, 255, 255);
            doc.text(`${idx + 1}`, ax, ay, { align: 'center', baseline: 'middle' });

            if (ann.text) {
                doc.setTextColor(30, 41, 59);
                doc.setFontSize(7.5);
                doc.text(ann.text, ax + 3.5, ay, { baseline: 'middle' });
            }
        });


        // 9. Net Area Calculation & Title Block Metadata
        let netAreaM2 = Math.abs(signedArea / 2);
        for (const st of structures) {
            if (st.kind === 'circle') {
                const r = st.diameterM / 2;
                netAreaM2 -= Math.PI * r * r;
            } else {
                netAreaM2 -= st.widthM * st.depthM;
            }
        }
        netAreaM2 = Math.max(0, netAreaM2);

        const tbTop = pageH - 10 - titleBlockH;
        doc.setTextColor(15, 23, 42);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.text('SITE ROOM MEASUREMENT', 15, tbTop + 7);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.5);
        doc.setTextColor(71, 85, 105);
        const dateStr = new Date().toLocaleDateString();
        doc.text(
            `Net Floor Area: ${formatAreaLabel(netAreaM2, unit)}   |   Perimeter: ${formatMetricOrImperial(perimM, unit)}   |   Date: ${dateStr}`,
            15,
            tbTop + 14
        );
        doc.text(
            `Scale: 1:${chosenScale} @ A4 ${isLandscape ? 'Landscape' : 'Portrait'} (Do not scale from print if 'Fit to Page' is enabled)`,
            15,
            tbTop + 20.5
        );

        // 10. Physical 1-Meter Verification Scale Bar (Right side of Title Block)
        const barLenMm = Math.min(mmPerMeter, 50); // 1m bar (or 0.5m if at 1:20)
        const barMeters = barLenMm / mmPerMeter;
        const barX = pageW - 15 - barLenMm;
        const barY = tbTop + 13;

        doc.setDrawColor(15, 23, 42);
        doc.setLineWidth(0.5);
        doc.rect(barX, barY, barLenMm, 3);
        doc.setFillColor(15, 23, 42);
        doc.rect(barX, barY, barLenMm / 2, 3, 'F');
        doc.setFontSize(7.5);
        doc.text('0', barX, barY - 1.5, { align: 'center' });
        doc.text(`${barMeters} m`, barX + barLenMm, barY - 1.5, { align: 'center' });

        doc.save(filename);
    }

    // png exporter
    async function shareOrDownloadPNG(state, filename = 'room-plan.png') {
        const { vertices, openings, structures, internalWalls = [], radialLines = [], annotations = [],
            pixelsPerMeter, unit } = state;
        if (!vertices || vertices.length < 3) return;

        // 1. Find room bounding box in world pixels
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const v of vertices) {
            if (v.x < minX) minX = v.x;
            if (v.y < minY) minY = v.y;
            if (v.x > maxX) maxX = v.x;
            if (v.y > maxY) maxY = v.y;
        }

        const roomW = Math.max(maxX - minX, 50);
        const roomH = Math.max(maxY - minY, 50);

        // 2. Build a crisp 1200px-wide offscreen canvas with a summary footer
        const targetW = 1200;
        const pad = 90;
        const footerH = 84;
        const scale = (targetW - pad * 2) / roomW;
        const targetH = Math.round(roomH * scale + pad * 2 + footerH);

        const off = document.createElement('canvas');
        off.width = targetW;
        off.height = targetH;
        const c = off.getContext('2d');

        // Clean white background & subtle grid
        c.fillStyle = '#ffffff';
        c.fillRect(0, 0, targetW, targetH);

        c.strokeStyle = '#f1f5f9';
        c.lineWidth = 1;
        const gridStep = 40;
        c.beginPath();
        for (let x = 0; x < targetW; x += gridStep) { c.moveTo(x, 0); c.lineTo(x, targetH - footerH); }
        for (let y = 0; y < targetH - footerH; y += gridStep) { c.moveTo(0, y); c.lineTo(targetW, y); }
        c.stroke();

        const toX = (wx) => pad + (wx - minX) * scale;
        const toY = (wy) => pad + (wy - minY) * scale;
        const n = vertices.length;

        // Floor fill
        c.fillStyle = 'rgba(37, 99, 235, 0.06)';
        c.beginPath();
        c.moveTo(toX(vertices[0].x), toY(vertices[0].y));
        for (let i = 1; i < n; i++) c.lineTo(toX(vertices[i].x), toY(vertices[i].y));
        c.closePath();
        c.fill();

        // Walls & dimension labels
        let signedArea = 0;
        let perimPx = 0;
        for (let k = 0; k < n; k++) {
            const p1 = vertices[k];
            const p2 = vertices[(k + 1) % n];
            signedArea += p1.x * p2.y - p2.x * p1.y;
            perimPx += Math.hypot(p2.x - p1.x, p2.y - p1.y);
        }
        const sign = signedArea >= 0 ? 1 : -1;

        c.strokeStyle = '#0f172a';
        c.lineWidth = 6;
        c.lineCap = 'round';
        c.font = 'bold 20px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        c.textAlign = 'center';
        c.textBaseline = 'middle';

        for (let i = 0; i < n; i++) {
            const a = vertices[i];
            const b = vertices[(i + 1) % n];
            const x1 = toX(a.x), y1 = toY(a.y);
            const x2 = toX(b.x), y2 = toY(b.y);

            c.beginPath();
            c.moveTo(x1, y1);
            c.lineTo(x2, y2);
            c.stroke();

            const dx = x2 - x1;
            const dy = y2 - y1;
            const len = Math.hypot(dx, dy) || 1;
            const outX = (dy / len) * sign;
            const outY = (-dx / len) * sign;

            const wallM = Math.hypot(b.x - a.x, b.y - a.y) / pixelsPerMeter;
            const label = formatMetricOrImperial(wallM, unit);
            const textW = c.measureText(label).width;
            const lx = (x1 + x2) / 2 + outX * (22 + textW / 2);
            const ly = (y1 + y2) / 2 + outY * 24;

            c.fillStyle = '#1e293b';
            c.fillText(label, lx, ly);
        }

        // Openings
        for (const op of openings) {
            const a = vertices[op.wallIdx];
            const b = vertices[(op.wallIdx + 1) % n];
            if (!a || !b) continue;

            const x1 = toX(a.x), y1 = toY(a.y);
            const x2 = toX(b.x), y2 = toY(b.y);
            const wallLen = Math.hypot(x2 - x1, y2 - y1);
            const angle = Math.atan2(y2 - y1, x2 - x1);
            const spanPx = Math.min(wallLen * 0.9, op.widthMeters * pixelsPerMeter * scale);
            const cx = x1 + (x2 - x1) * op.t;
            const cy = y1 + (y2 - y1) * op.t;

            c.save();
            c.translate(cx, cy);
            c.rotate(angle);
            c.fillStyle = '#ffffff';
            c.fillRect(-spanPx / 2, -6, spanPx, 12);

            if (op.type === 'door') {
                const dirX = (op.flip % 2 === 0) ? 1 : -1;
                const dirY = (op.flip < 2) ? 1 : -1;
                const hingeX = -dirX * (spanPx / 2);
                c.strokeStyle = '#d97706';
                c.lineWidth = 3;
                c.beginPath();
                c.moveTo(hingeX, 0);
                c.lineTo(hingeX, dirY * spanPx);
                c.stroke();
            } else {
                c.strokeStyle = '#0284c7';
                c.lineWidth = 3;
                c.strokeRect(-spanPx / 2, -4, spanPx, 8);
            }
            c.restore();
        }

        // Internal Columns & Standalone Walls
        for (const st of structures) {
            if (st.kind === 'circle') {
                const rPx = (st.diameterM * pixelsPerMeter * scale) / 2;
                c.fillStyle = '#0f172a';
                c.beginPath();
                c.arc(toX(st.x), toY(st.y), rPx, 0, Math.PI * 2);
                c.fill();
                continue;
            }
            const wPx = st.widthM * pixelsPerMeter * scale;
            const dPx = st.depthM * pixelsPerMeter * scale;
            c.save();
            c.translate(toX(st.x), toY(st.y));
            c.rotate(st.angle);
            c.fillStyle = '#0f172a';
            c.fillRect(-wPx / 2, -dPx / 2, wPx, dPx);
            c.restore();
        }

        // Dashed Perpendicular Wall-Offset Lines for Structures
        for (const st of structures) {
            const offsets = computeStructureOffsets(st, vertices, pixelsPerMeter);
            for (const line of offsets) {
                const x1 = toX(line.start.x), y1 = toY(line.start.y);
                const x2 = toX(line.end.x), y2 = toY(line.end.y);

                c.save();
                c.strokeStyle = '#d97706';
                c.lineWidth = 2.5;
                c.setLineDash([7, 7]);
                c.beginPath();
                c.moveTo(x1, y1);
                c.lineTo(x2, y2);
                c.stroke();
                c.setLineDash([]);

                // Perpendicular end tick at wall
                const tick = 7;
                c.beginPath();
                c.moveTo(x2 - line.ux * tick, y2 - line.uy * tick);
                c.lineTo(x2 + line.ux * tick, y2 + line.uy * tick);
                c.stroke();

                // Amber pill badge
                const label = formatMetricOrImperial(line.distM, unit);
                c.font = 'bold 16px -apple-system, sans-serif';
                const textW = c.measureText(label).width;
                const padX = 8;
                const boxH = 24;
                const mx = (x1 + x2) / 2;
                const my = (y1 + y2) / 2;

                c.fillStyle = '#fffbeb';
                c.strokeStyle = '#f59e0b';
                c.lineWidth = 1.5;
                c.beginPath();
                if (c.roundRect) {
                    c.roundRect(mx - textW / 2 - padX, my - boxH / 2, textW + padX * 2, boxH, 6);
                } else {
                    c.rect(mx - textW / 2 - padX, my - boxH / 2, textW + padX * 2, boxH);
                }
                c.fill();
                c.stroke();

                c.fillStyle = '#b45309';
                c.textAlign = 'center';
                c.textBaseline = 'middle';
                c.fillText(label, mx, my);
                c.restore();
            }
        }
        // Internal Walls
        for (const iw of internalWalls) {
            const x1 = toX(iw.p1.x), y1 = toY(iw.p1.y);
            const x2 = toX(iw.p2.x), y2 = toY(iw.p2.y);
            c.strokeStyle = '#334155';
            c.lineWidth = 5;
            c.lineCap = 'round';
            c.beginPath();
            c.moveTo(x1, y1);
            c.lineTo(x2, y2);
            c.stroke();

            const lenM = Math.hypot(iw.p2.x - iw.p1.x, iw.p2.y - iw.p1.y) / pixelsPerMeter;
            c.font = 'bold 17px -apple-system, sans-serif';
            c.fillStyle = '#334155';
            c.textAlign = 'center';
            c.fillText(formatMetricOrImperial(lenM, unit), (x1 + x2) / 2, (y1 + y2) / 2 - 12);
        }

        // Radial Distance Circles
        for (const rl of radialLines) {
            const cx = toX(rl.p1.x), cy = toY(rl.p1.y);
            const px = toX(rl.p2.x), py = toY(rl.p2.y);
            const rPx = Math.hypot(px - cx, py - cy);
            if (rPx <= 1) continue;

            c.save();
            c.strokeStyle = 'rgba(13, 148, 136, 0.5)';
            c.lineWidth = 2;
            c.setLineDash([5, 7]);
            c.beginPath();
            c.arc(cx, cy, rPx, 0, Math.PI * 2);
            c.stroke();

            c.strokeStyle = '#0d9488';
            c.lineWidth = 2.5;
            c.setLineDash([8, 6]);
            c.beginPath();
            c.moveTo(cx, cy);
            c.lineTo(px, py);
            c.stroke();
            c.setLineDash([]);

            const rM = Math.hypot(rl.p2.x - rl.p1.x, rl.p2.y - rl.p1.y) / pixelsPerMeter;
            const label = `R ${formatMetricOrImperial(rM, unit)}`;
            c.font = 'bold 16px -apple-system, sans-serif';
            const tw = c.measureText(label).width;
            const mx = (cx + px) / 2, my = (cy + py) / 2;

            c.fillStyle = '#f0fdfa';
            c.strokeStyle = '#0d9488';
            c.lineWidth = 1.5;
            c.beginPath();
            if (c.roundRect) c.roundRect(mx - tw / 2 - 8, my - 13, tw + 16, 26, 6);
            else c.rect(mx - tw / 2 - 8, my - 13, tw + 16, 26);
            c.fill();
            c.stroke();

            c.fillStyle = '#0f766e';
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText(label, mx, my);
            c.restore();
        }

        // Survey Annotations
        annotations.forEach((ann, idx) => {
            const ax = toX(ann.x), ay = toY(ann.y);
            c.save();
            c.fillStyle = '#7c3aed';
            c.strokeStyle = '#ffffff';
            c.lineWidth = 2.5;
            c.beginPath();
            c.arc(ax, ay, 14, 0, Math.PI * 2);
            c.fill();
            c.stroke();

            c.fillStyle = '#ffffff';
            c.font = 'bold 15px -apple-system, sans-serif';
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText(`${idx + 1}`, ax, ay);

            if (ann.text) {
                c.font = '600 16px -apple-system, sans-serif';
                const tw = c.measureText(ann.text).width;
                const tx = ax + 20;
                c.fillStyle = 'rgba(255, 255, 255, 0.94)';
                c.strokeStyle = '#cbd5e1';
                c.lineWidth = 1.5;
                c.beginPath();
                if (c.roundRect) c.roundRect(tx - 6, ay - 14, tw + 12, 28, 6);
                else c.rect(tx - 6, ay - 14, tw + 12, 28);
                c.fill();
                c.stroke();

                c.fillStyle = '#1e293b';
                c.textAlign = 'left';
                c.fillText(ann.text, tx, ay);
            }
            c.restore();
        });

        // Corner Dots
        for (let i = 0; i < n; i++) {
            c.fillStyle = '#ffffff';
            c.strokeStyle = '#0f172a';
            c.lineWidth = 3;
            c.beginPath();
            c.arc(toX(vertices[i].x), toY(vertices[i].y), 7, 0, Math.PI * 2);
            c.fill();
            c.stroke();
        }

        // Summary Footer Bar
        let netAreaM2 = Math.abs(signedArea / 2) / (pixelsPerMeter * pixelsPerMeter);
        for (const st of structures) {
            if (st.kind === 'circle') {
                const r = st.diameterM / 2;
                netAreaM2 -= Math.PI * r * r;
            } else {
                netAreaM2 -= st.widthM * st.depthM;
            }
        }
        netAreaM2 = Math.max(0, netAreaM2);
        const perimM = perimPx / pixelsPerMeter;

        const fy = targetH - footerH;
        c.fillStyle = '#f8fafc';
        c.fillRect(0, fy, targetW, footerH);
        c.strokeStyle = '#e2e8f0';
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(0, fy);
        c.lineTo(targetW, fy);
        c.stroke();

        c.fillStyle = '#0f172a';
        c.textAlign = 'left';
        c.font = 'bold 22px -apple-system, sans-serif';
        c.fillText(
            `Net Area: ${formatAreaLabel(netAreaM2, unit)}   •   Perimeter: ${formatMetricOrImperial(perimM, unit)}`,
            36,
            fy + footerH / 2
        );

        c.fillStyle = '#64748b';
        c.textAlign = 'right';
        c.font = '600 18px -apple-system, sans-serif';
        c.fillText(new Date().toLocaleDateString(), targetW - 36, fy + footerH / 2);

        // 3. Direct download to phone/desktop storage (Downloads / Files)
        off.toBlob((blob) => {
            if (!blob) return;
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        }, 'image/png');
    }

    return { downloadDXF, downloadPDF, shareOrDownloadPNG };
})();