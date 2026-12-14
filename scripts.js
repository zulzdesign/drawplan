const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');

// State
let width = window.innerWidth;
let height = window.innerHeight;
let dpr = window.devicePixelRatio || 1;

let unit = 'm'; // 'm' | 'cm' | 'ft' | 'in'
let pixelsPerMeter = 80; // Default initial scale
let hasCalibratedScale = false;

// Structures: [{ id, kind: 'column'|'wall', x, y, widthM, depthM, angle }]
let structures = [];
let selectedStructureId = null;
let internalWalls = [];   // [{ id, p1: {x, y}, p2: {x, y} }]
let radialLines = [];     // [{ id, p1: {x, y}, p2: {x, y} }]
let annotations = [];     // [{ id, x, y, text }]

let selectedIwId = null;
let selectedRadialId = null;
let selectedAnnotationId = null;
let iwExtendSide = 'end';


// Room geometry: vertices = [{x, y}], openings = [{id, wallIdx, t, widthMeters, type, flip}]
let vertices = [];
let openings = [];

// Drawing / Interaction state
let isSketching = false;
let rawStroke = [];

let selectedWallIdx = null;
let selectedOpeningId = null;
let selectedCornerIdx = null;

let activeGuides = { x: [], y: [] };
let dragState = null;

// Camera / View state
let camX = 0;
let camY = 0;
let camZoom = 1;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;

let isPanning = false;
let panStart = { x: 0, y: 0 };
let activePointers = new Map();
let pinchStartDist = 0;
let pinchStartZoom = 1;
let pinchCenterWorld = { x: 0, y: 0 };

// canvas setup
function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    width = rect.width;
    height = rect.height;
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    render();
}
window.addEventListener('resize', resizeCanvas);
if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', resizeCanvas);
}
new ResizeObserver(resizeCanvas).observe(canvas);
resizeCanvas();

function screenToWorld(pt) {
    return {
        x: (pt.x - camX) / camZoom,
        y: (pt.y - camY) / camZoom
    };
}

// helper Pointer 
function getScreenPos(e) {
    const rect = canvas.getBoundingClientRect();
    return {
        x: ((e.clientX - rect.left) / rect.width) * width,
        y: ((e.clientY - rect.top) / rect.height) * height
    };
}

function getPointerPos(e) {
    return screenToWorld(getScreenPos(e));
}

// Camera controller
function updateZoomBadge() {
    const badge = document.getElementById('zoomResetBtn');
    if (badge) {
        badge.textContent = `${Math.round(camZoom * 100)}%`;
    }
}
function zoomAtScreenPoint(newZoom, screenPt) {
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, newZoom));
    const worldBefore = screenToWorld(screenPt);
    camZoom = clamped;
    camX = screenPt.x - worldBefore.x * camZoom;
    camY = screenPt.y - worldBefore.y * camZoom;
    updateZoomBadge();
    render();
}
function fitView() {
    if (vertices.length === 0) {
        camX = 0;
        camY = 0;
        camZoom = 1;
        updateZoomBadge();
        render();
        return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const v of vertices) {
        if (v.x < minX) minX = v.x;
        if (v.y < minY) minY = v.y;
        if (v.x > maxX) maxX = v.x;
        if (v.y > maxY) maxY = v.y;
    }
    const padding = 80;
    const roomW = Math.max(maxX - minX, 50);
    const roomH = Math.max(maxY - minY, 50);
    const scaleX = (width - padding * 2) / roomW;
    const scaleY = (height - padding * 2) / roomH;
    camZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.min(scaleX, scaleY, 1.5)));

    const roomCenterX = (minX + maxX) / 2;
    const roomCenterY = (minY + maxY) / 2;
    camX = width / 2 - roomCenterX * camZoom;
    camY = height / 2 - roomCenterY * camZoom;
    updateZoomBadge();
    render();
}

// Unit conversion helpers
function metersToUnit(m) {
    if (unit === 'cm') return m * 100;
    if (unit === 'ft') return m * 3.28084;
    if (unit === 'in') return m * 39.3701;
    return m;
}
function unitToMeters(val) {
    if (unit === 'cm') return val / 100;
    if (unit === 'ft') return val / 3.28084;
    if (unit === 'in') return val / 39.3701;
    return val;
}
function formatLength(m) {
    const val = metersToUnit(m);
    if (unit === 'cm') return `${Math.round(val)} cm`;
    if (unit === 'ft') return `${val.toFixed(2)} ft`;
    if (unit === 'in') return `${Math.round(val)} in`;
    return `${val.toFixed(2)} m`;
}
function formatArea(sqMeters) {
    if (unit === 'cm') return `${Math.round(sqMeters * 10000)} cm²`;
    if (unit === 'ft') return `${(sqMeters * 10.7639).toFixed(2)} ft²`;
    if (unit === 'in') return `${Math.round(sqMeters * 1550.0031)} in²`;
    return `${sqMeters.toFixed(2)} m²`;
}

// Geometry utilities
function dist(a, b) {
    return Math.hypot(b.x - a.x, b.y - a.y);
}
function pointToSegmentDist(p, a, b) {
    const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    if (l2 === 0) return { dist: dist(p, a), t: 0, proj: { ...a } };
    let t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2;
    t = Math.max(0, Math.min(1, t));
    const proj = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
    return { dist: dist(p, proj), t, proj };
}
function lineIntersection(p1, p2, p3, p4) {
    const denom = (p1.x - p2.x) * (p3.y - p4.y) - (p1.y - p2.y) * (p3.x - p4.x);
    if (Math.abs(denom) < 1e-4) return null;
    const t = ((p1.x - p3.x) * (p3.y - p4.y) - (p1.y - p3.y) * (p3.x - p4.x)) / denom;
    return {
        x: p1.x + t * (p2.x - p1.x),
        y: p1.y + t * (p2.y - p1.y)
    };
}
function rdp(points, epsilon) {
    if (points.length < 3) return points;
    let maxDist = 0;
    let index = 0;
    const end = points.length - 1;
    for (let i = 1; i < end; i++) {
        const d = pointToSegmentDist(points[i], points[0], points[end]).dist;
        if (d > maxDist) {
            index = i;
            maxDist = d;
        }
    }
    if (maxDist > epsilon) {
        const left = rdp(points.slice(0, index + 1), epsilon);
        const right = rdp(points.slice(index), epsilon);
        return left.slice(0, -1).concat(right);
    }
    return [points[0], points[end]];
}
// structure renderer helper
function updateStructureFab() {
    const fab = document.getElementById('structureFabWrap');
    if (fab) {
        fab.style.display = vertices.length >= 3 ? 'flex' : 'none';
    }
    document.getElementById('clearBtn').style.display = vertices.length >= 3 ? 'flex' : 'none';
}
function processSketch(stroke) {
    if (stroke.length < 5) return;
    let pts = rdp(stroke, 18 / camZoom);
    if (pts.length < 3) return;
    if (dist(pts[0], pts[pts.length - 1]) < 60 / camZoom && pts.length > 3) {
        pts.pop();
    }
    for (let i = 0; i < pts.length; i++) {
        const nextIdx = (i + 1) % pts.length;
        const dx = pts[nextIdx].x - pts[i].x;
        const dy = pts[nextIdx].y - pts[i].y;
        const angle = Math.atan2(dy, dx) * (180 / Math.PI);
        const snapAngles = [0, 90, 180, -180, -90];
        for (const sa of snapAngles) {
            if (Math.abs(angle - sa) < 18) {
                const len = Math.hypot(dx, dy);
                const rad = sa * (Math.PI / 180);
                if (nextIdx !== 0) {
                    pts[nextIdx].x = pts[i].x + Math.cos(rad) * len;
                    pts[nextIdx].y = pts[i].y + Math.sin(rad) * len;
                }
                break;
            }
        }
    }
    const cleaned = [];
    for (let i = 0; i < pts.length; i++) {
        const prev = cleaned[cleaned.length - 1];
        if (!prev || dist(prev, pts[i]) > 20 / camZoom) {
            cleaned.push(pts[i]);
        }
    }
    if (cleaned.length >= 3) {
        HistoryManager.save();
        vertices = cleaned;
        openings = [];
        structures = [];
        internalWalls = [];
        radialLines = [];
        annotations = [];
        hasCalibratedScale = false;
        document.getElementById('emptyHint').style.display = 'none';
        updateStructureFab();
        updateStats();
        render();
    }
}

function updateStats() {
    if (vertices.length < 3) {
        document.getElementById('areaVal').textContent = formatArea(0);
        document.getElementById('perimVal').textContent = formatLength(0);
        return;
    }
    let perimPx = 0;
    let areaPx2 = 0;
    const n = vertices.length;
    for (let i = 0; i < n; i++) {
        const a = vertices[i];
        const b = vertices[(i + 1) % n];
        perimPx += dist(a, b);
        areaPx2 += a.x * b.y - b.x * a.y;
    }
    const perimMeters = perimPx / pixelsPerMeter;
    let areaMeters = Math.abs(areaPx2 / 2) / (pixelsPerMeter * pixelsPerMeter);

    // Deduct footprints of internal columns and standalone walls
    for (const st of structures) {
        if (st.kind === 'circle') {
            const r = st.diameterM / 2;
            areaMeters -= Math.PI * r * r;
        } else {
            areaMeters -= st.widthM * st.depthM;
        }
    }
    areaMeters = Math.max(0, areaMeters);

    document.getElementById('perimVal').textContent = formatLength(perimMeters);
    document.getElementById('areaVal').textContent = formatArea(areaMeters);
}


// Handles & Hit Testing (scaled cleanly for zoom)
function getCornerHandlePos(idx) {
    const n = vertices.length;
    const curr = vertices[idx];
    const prev = vertices[(idx - 1 + n) % n];
    const next = vertices[(idx + 1) % n];

    const v1x = prev.x - curr.x, v1y = prev.y - curr.y;
    const v2x = next.x - curr.x, v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y) || 1;
    const l2 = Math.hypot(v2x, v2y) || 1;

    let bx = -(v1x / l1 + v2x / l2);
    let by = -(v1y / l1 + v2y / l2);
    const bl = Math.hypot(bx, by);

    if (bl < 0.01) {
        bx = 0.707;
        by = 0.707;
    } else {
        bx /= bl;
        by /= bl;
    }

    const offset = 36 / camZoom;
    return { x: curr.x + bx * offset, y: curr.y + by * offset };
}

function getWallHandlePos(idx) {
    const n = vertices.length;
    const a = vertices[idx];
    const b = vertices[(idx + 1) % n];
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;

    let signedArea = 0;
    for (let k = 0; k < n; k++) {
        const p1 = vertices[k];
        const p2 = vertices[(k + 1) % n];
        signedArea += p1.x * p2.y - p2.x * p1.y;
    }
    const sign = signedArea >= 0 ? 1 : -1;
    const outX = (-dy / len) * sign;
    const outY = (dx / len) * sign;

    const offset = 32 / camZoom;
    return { x: midX + outX * offset, y: midY + outY * offset };
}

// internalwall helper
function getIwEndpointHandlePos(iw, endKey) {
    const pt = iw[endKey];
    const other = endKey === 'p1' ? iw.p2 : iw.p1;
    const dx = pt.x - other.x;
    const dy = pt.y - other.y;
    const len = Math.hypot(dx, dy) || 1;
    // Offset 32px outward past the endpoint along the wall's direction
    const offset = 32 / camZoom;
    return {
        x: pt.x + (dx / len) * offset,
        y: pt.y + (dy / len) * offset
    };
}


function getStructureRotateHandlePos(st) {
    const halfD = (st.depthM * pixelsPerMeter) / 2;
    const stemOffset = halfD + 28 / camZoom;
    // Place handle along the structure's local "up" direction (-Y rotated by st.angle)
    return {
        x: st.x + Math.sin(st.angle) * stemOffset,
        y: st.y - Math.cos(st.angle) * stemOffset
    };
}

// snap function helper
function snapToSurveyPoint(pos) {
    const tol = 14 / camZoom;
    // 1. Snap to outer corners
    for (const v of vertices) {
        if (dist(pos, v) < tol) return { x: v.x, y: v.y };
    }
    // 2. Snap to internal wall endpoints
    for (const iw of internalWalls) {
        if (dist(pos, iw.p1) < tol) return { x: iw.p1.x, y: iw.p1.y };
        if (dist(pos, iw.p2) < tol) return { x: iw.p2.x, y: iw.p2.y };
    }
    // 3. Snap to intersections between internal walls and outer walls
    for (const iw of internalWalls) {
        for (let i = 0; i < vertices.length; i++) {
            const inter = lineIntersection(iw.p1, iw.p2, vertices[i], vertices[(i + 1) % vertices.length]);
            if (inter && dist(pos, inter) < tol) return inter;
        }
    }
    return pos;
}

function findHit(pos, skipCorners = false) {
    const n = vertices.length;
    if (n < 3) return null;

    const tol = 24 / camZoom;

    // 1. Selected structure's rotation handle
    if (selectedStructureId) {
        const st = structures.find(s => s.id === selectedStructureId);
        if (st) {
            const rotHandle = getStructureRotateHandlePos(st);
            if (dist(pos, rotHandle) < 22 / camZoom) {
                return { type: 'structure_rotate', id: st.id };
            }
        }
    }

    // 1.5 Annotations
    for (let i = annotations.length - 1; i >= 0; i--) {
        const ann = annotations[i];
        if (dist(pos, ann) < 20 / camZoom) {
            return { type: 'annotation', id: ann.id };
        }
    }

    // 1.6 Radial distance endpoints (p1 & p2)
    for (let i = radialLines.length - 1; i >= 0; i--) {
        const rl = radialLines[i];
        if (dist(pos, rl.p1) < 22 / camZoom) return { type: 'radial_pt', id: rl.id, end: 'p1' };
        if (dist(pos, rl.p2) < 22 / camZoom) return { type: 'radial_pt', id: rl.id, end: 'p2' };
        if (pointToSegmentDist(pos, rl.p1, rl.p2).dist < 18 / camZoom) {
            return { type: 'radial_body', id: rl.id };
        }
    }

    // 1.7 Internal walls (endpoints first, then body)
    for (let i = internalWalls.length - 1; i >= 0; i--) {
        const iw = internalWalls[i];
        if (dist(pos, iw.p1) < 22 / camZoom) return { type: 'iw_pt', id: iw.id, end: 'p1' };
        if (dist(pos, iw.p2) < 22 / camZoom) return { type: 'iw_pt', id: iw.id, end: 'p2' };
        if (pointToSegmentDist(pos, iw.p1, iw.p2).dist < 18 / camZoom) {
            return { type: 'iw_body', id: iw.id };
        }
    }


    // 2. Selected wall's floating move handle
    if (selectedWallIdx !== null && vertices[selectedWallIdx]) {
        const wallHandle = getWallHandlePos(selectedWallIdx);
        if (dist(pos, wallHandle) < 26 / camZoom) {
            return { type: 'wall', idx: selectedWallIdx };
        }
    }
    if (!skipCorners) {
        // 0. Selected corner's floating move handle
        if (selectedCornerIdx !== null && vertices[selectedCornerIdx]) {
            const handlePos = getCornerHandlePos(selectedCornerIdx);
            if (dist(pos, handlePos) < tol) {
                return { type: 'corner', idx: selectedCornerIdx };
            }
        }
    }
    // 0. Selected internal wall's active floating endpoint handle
    if (selectedIwId) {
        const iw = internalWalls.find(w => w.id === selectedIwId);
        if (iw) {
            const activeKey = iwExtendSide === 'start' ? 'p1' : 'p2';
            if (dist(pos, getIwEndpointHandlePos(iw, activeKey)) < 26 / camZoom) {
                return { type: 'iw_pt', id: iw.id, end: activeKey };
            }
        }
    }

    // 3 Opening location lock toggle badge
    if (selectedOpeningId) {
        const op = openings.find(o => o.id === selectedOpeningId);
        if (op) {
            const badgePos = getOpeningPosLockBadgePos(op);
            if (dist(pos, badgePos) < 18 / camZoom) {
                return { type: 'opening_pos_lock', id: op.id };
            }
        }
    }

    // 4. Selected opening edge handles (only when unlocked)
    if (selectedOpeningId) {
        const op = openings.find(o => o.id === selectedOpeningId);
        if (op && !op.locked) {
            const a = vertices[op.wallIdx];
            const b = vertices[(op.wallIdx + 1) % n];
            const wallLen = dist(a, b);
            const halfSpanT = ((op.widthMeters * pixelsPerMeter) / 2) / wallLen;
            const tStart = Math.max(0, op.t - halfSpanT);
            const tEnd = Math.min(1, op.t + halfSpanT);
            const pStart = { x: a.x + (b.x - a.x) * tStart, y: a.y + (b.y - a.y) * tStart };
            const pEnd = { x: a.x + (b.x - a.x) * tEnd, y: a.y + (b.y - a.y) * tEnd };
            if (dist(pos, pStart) < 22 / camZoom) return { type: 'opening_edge', id: op.id, side: 'start' };
            if (dist(pos, pEnd) < 22 / camZoom) return { type: 'opening_edge', id: op.id, side: 'end' };
        }
    }
    if (!skipCorners) {
        // 2. Corners
        for (let i = 0; i < n; i++) {
            if (dist(pos, vertices[i]) < 22 / camZoom) {
                return { type: 'corner', idx: i };
            }
        }
    }

    // 5. Openings body
    for (const op of openings) {
        const a = vertices[op.wallIdx];
        const b = vertices[(op.wallIdx + 1) % n];
        const center = { x: a.x + (b.x - a.x) * op.t, y: a.y + (b.y - a.y) * op.t };
        const halfPx = Math.max(20 / camZoom, (op.widthMeters * pixelsPerMeter) / 2);
        if (dist(pos, center) < halfPx) {
            return { type: 'opening', id: op.id };
        }
    }

    // 6. Structures (Circles & Columns)
    for (let i = structures.length - 1; i >= 0; i--) {
        const st = structures[i];
        if (st.kind === 'circle') {
            if (dist(pos, st) <= (st.diameterM * pixelsPerMeter) / 2 + 12 / camZoom) {
                return { type: 'structure', id: st.id };
            }
            continue;
        }
        const local = worldToStructureLocal(pos, st);
        const halfW = (st.widthM * pixelsPerMeter) / 2;
        const halfD = (st.depthM * pixelsPerMeter) / 2;
        const pad = 12 / camZoom;

        if (Math.abs(local.x) <= halfW + pad && Math.abs(local.y) <= halfD + pad) {
            return { type: 'structure', id: st.id };
        }
    }


    // 7. Walls
    let bestWall = null;
    let minWallDist = tol;
    for (let i = 0; i < n; i++) {
        const a = vertices[i];
        const b = vertices[(i + 1) % n];
        const d = pointToSegmentDist(pos, a, b).dist;
        if (d < minWallDist) {
            minWallDist = d;
            bestWall = i;
        }
    }
    if (bestWall !== null) return { type: 'wall', idx: bestWall };
    return null;

}

// Helper: transform world point into structure's local unrotated space
function worldToStructureLocal(pt, st) {
    const dx = pt.x - st.x;
    const dy = pt.y - st.y;
    const cos = Math.cos(-st.angle);
    const sin = Math.sin(-st.angle);
    return {
        x: dx * cos - dy * sin,
        y: dx * sin + dy * cos
    };
}

// Pointer & Wheel Events
let pointerDownScreen = null;
let pointerDownPos = null;
let movedDuringPointer = false;
const DRAG_SLOP_PX = 8; // Minimum finger travel (in screen pixels) before dragging starts
let dragUnlocked = false;
let tappedSameCornerIdx = null;


canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const screenPt = getScreenPos(e);
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    zoomAtScreenPoint(camZoom * factor, screenPt);
}, { passive: false });

let didSaveDragHistory = false;


// pointerdown setting up
canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    document.getElementById('toolPopover')?.classList.remove('open');
    activePointers.set(e.pointerId, getScreenPos(e));
    if (activePointers.size === 2) {
        isSketching = false;
        rawStroke = [];
        dragState = null;
        isPanning = true;
        const pts = Array.from(activePointers.values());
        pinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        pinchStartZoom = camZoom;
        const midScreen = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        pinchCenterWorld = screenToWorld(midScreen);
        return;
    }
    const screenPt = getScreenPos(e);
    const pos = screenToWorld(screenPt);
    pointerDownPos = pos;
    pointerDownScreen = screenPt;
    movedDuringPointer = false;
    tappedSameCornerIdx = null;
    didSaveDragHistory = false;
    if (e.button === 1) {
        isPanning = true;
        panStart = { x: screenPt.x - camX, y: screenPt.y - camY };
        return;
    }
    if (vertices.length === 0) {
        isSketching = true;
        rawStroke = [pos];
        document.getElementById('emptyHint').style.display = 'none';
        render();
        return;
    }
    const hit = findHit(pos);
    if (!hit) {
        isPanning = true;
        panStart = { x: screenPt.x - camX, y: screenPt.y - camY };
        closeSheets();
        render();
        return;
    }
    if (hit.type === 'opening_pos_lock') {
        const op = openings.find(o => o.id === hit.id);
        if (op) {
            HistoryManager.save();
            op.posLocked = !op.posLocked;
            selectedOpeningId = op.id;
            selectedWallIdx = null;
            selectedCornerIdx = null;
            openOpeningSheet(op.id);
            render();
        }
        return;
    }
    if (hit.type === 'opening_edge') {
        HistoryManager.save();
        didSaveDragHistory = true;
        dragState = { type: 'opening_edge', id: hit.id, side: hit.side };
    } else if (hit.type === 'corner') {
        HistoryManager.save();
        didSaveDragHistory = true;
        const isOnVertex = dist(pos, vertices[hit.idx]) < 22 / camZoom;
        if (selectedCornerIdx === hit.idx && isOnVertex) {
            tappedSameCornerIdx = hit.idx;
        }
        selectedCornerIdx = hit.idx;
        selectedWallIdx = null;
        selectedOpeningId = null;
        dragState = {
            type: 'corner',
            idx: hit.idx,
            offsetX: vertices[hit.idx].x - pos.x,
            offsetY: vertices[hit.idx].y - pos.y
        };
        openCornerSheet(hit.idx);
        render();
    } else if (hit.type === 'opening') {
        HistoryManager.save();
        didSaveDragHistory = true;
        selectedOpeningId = hit.id;
        selectedWallIdx = null;
        selectedCornerIdx = null;
        dragState = { type: 'opening_move', id: hit.id };
        openOpeningSheet(hit.id);
        render();
    } else if (hit.type === 'wall') {
        HistoryManager.save();
        didSaveDragHistory = true;
        selectedWallIdx = hit.idx;
        selectedOpeningId = null;
        selectedCornerIdx = null;
        dragState = {
            type: 'wall',
            idx: hit.idx,
            startPointer: pos,
            origVertices: vertices.map(v => ({ ...v }))
        };
        openWallSheet(hit.idx);
        render();
    } else if (hit.type === 'structure') {
        const st = structures.find(s => s.id === hit.id);
        if (!st) return;

        HistoryManager.save();
        didSaveDragHistory = true;
        selectedStructureId = st.id;
        selectedWallIdx = null;
        selectedOpeningId = null;
        selectedCornerIdx = null;

        dragState = {
            type: 'structure',
            id: st.id,
            offsetX: st.x - pos.x,
            offsetY: st.y - pos.y
        };

        openStructureSheet(st.id);
        render();
    } else if (hit.type === 'structure_rotate') {
        const st = structures.find(s => s.id === hit.id);
        if (!st) return;

        HistoryManager.save();
        didSaveDragHistory = true;
        dragState = {
            type: 'structure_rotate',
            id: st.id
        };
        render();
    } else if (hit.type === 'annotation') {
        const ann = annotations.find(a => a.id === hit.id);
        if (!ann) return;
        HistoryManager.save();
        didSaveDragHistory = true;
        closeSheets();
        selectedAnnotationId = ann.id;
        document.getElementById('annotationTextInput').value = ann.text || '';
        document.getElementById('annotationSheet').classList.add('open');
        dragState = { type: 'annotation', id: ann.id, offsetX: ann.x - pos.x, offsetY: ann.y - pos.y };
        render();
    } else if (hit.type === 'radial_pt') {
        HistoryManager.save();
        didSaveDragHistory = true;
        openRadialSheet(hit.id);
        dragState = { type: 'radial_pt', id: hit.id, end: hit.end };
    } else if (hit.type === 'radial_body') {
        const rl = radialLines.find(r => r.id === hit.id);
        if (!rl) return;
        HistoryManager.save();
        didSaveDragHistory = true;
        openRadialSheet(hit.id);
        dragState = {
            type: 'radial_body',
            id: hit.id,
            startPointer: pos,
            origP1: { ...rl.p1 },
            origP2: { ...rl.p2 }
        };
    } else if (hit.type === 'iw_pt') {
        const iw = internalWalls.find(w => w.id === hit.id);
        if (!iw) return;
        HistoryManager.save();
        didSaveDragHistory = true;
        closeSheets();
        selectedIwId = hit.id;
        iwExtendSide = hit.end === 'p1' ? 'start' : 'end';
        document.getElementById('iwExtendStartBtn')?.classList.toggle('active', iwExtendSide === 'start');
        document.getElementById('iwExtendEndBtn')?.classList.toggle('active', iwExtendSide === 'end');
        openInternalWallSheet(hit.id);
        dragState = {
            type: 'iw_pt',
            id: hit.id,
            end: hit.end,
            offsetX: iw[hit.end].x - pos.x,
            offsetY: iw[hit.end].y - pos.y
        };
        render();
    } else if (hit.type === 'iw_body') {
        const iw = internalWalls.find(w => w.id === hit.id);
        if (!iw) return;
        HistoryManager.save();
        didSaveDragHistory = true;
        closeSheets();
        selectedIwId = iw.id;
        openInternalWallSheet(iw.id);
        dragState = {
            type: 'iw_body',
            id: iw.id,
            startPointer: pos,
            origP1: { ...iw.p1 },
            origP2: { ...iw.p2 }
        };
        render();
    }
});

// pointermove setting up
canvas.addEventListener('pointermove', (e) => {
    if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, getScreenPos(e));
    }
    // 2-finger pinch & pan
    if (activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        const currDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        const midScreen = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        camZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, pinchStartZoom * (currDist / pinchStartDist)));
        camX = midScreen.x - pinchCenterWorld.x * camZoom;
        camY = midScreen.y - pinchCenterWorld.y * camZoom;
        updateZoomBadge();
        render();
        return;
    }
    // 1-finger / middle-mouse background pan
    if (isPanning) {
        const screenPt = getScreenPos(e);
        camX = screenPt.x - panStart.x;
        camY = screenPt.y - panStart.y;
        render();
        return;
    }
    const pos = getPointerPos(e);
    if (pointerDownPos && dist(pos, pointerDownPos) > 5 / camZoom) {
        movedDuringPointer = true;
    }
    if (isSketching) {
        rawStroke.push(pos);
        render();
        return;
    }
    if (!dragState) return;

    // Require intentional finger movement (8 screen px) before shifting any geometry
    if (!dragUnlocked) {
        const currScreen = getScreenPos(e);
        if (pointerDownScreen && dist(currScreen, pointerDownScreen) < DRAG_SLOP_PX) {
            return; // Still within tap tolerance — do not move yet
        }
        dragUnlocked = true;
    }
    const n = vertices.length;
    if (dragState.type === 'corner') {
        const idx = dragState.idx;
        let nx = pos.x + (dragState.offsetX || 0);
        let ny = pos.y + (dragState.offsetY || 0);
        activeGuides = { x: [], y: [] };
        const snapThreshold = 10 / camZoom;
        for (let i = 0; i < n; i++) {
            if (i === idx) continue;
            if (Math.abs(nx - vertices[i].x) < snapThreshold) {
                nx = vertices[i].x;
                if (!activeGuides.x.includes(nx)) activeGuides.x.push(nx);
            }
            if (Math.abs(ny - vertices[i].y) < snapThreshold) {
                ny = vertices[i].y;
                if (!activeGuides.y.includes(ny)) activeGuides.y.push(ny);
            }
        }
        const prev = vertices[(idx - 1 + n) % n];
        const next = vertices[(idx + 1) % n];
        if (!activeGuides.x.includes(nx) && (Math.abs(nx - prev.x) < 1 || Math.abs(nx - next.x) < 1)) {
            activeGuides.x.push(nx);
        }
        if (!activeGuides.y.includes(ny) && (Math.abs(ny - prev.y) < 1 || Math.abs(ny - next.y) < 1)) {
            activeGuides.y.push(ny);
        }
        vertices[idx] = { x: nx, y: ny };
        updateStats();
        render();
    } else if (dragState.type === 'wall') {
        const i = dragState.idx;
        const j = (i + 1) % n;
        const prevIdx = (i - 1 + n) % n;
        const nextIdx = (j + 1) % n;
        const orig = dragState.origVertices;
        const a0 = orig[i];
        const b0 = orig[j];
        const wallDx = b0.x - a0.x;
        const wallDy = b0.y - a0.y;
        const len = Math.hypot(wallDx, wallDy);
        if (len < 1) return;
        const nx = -wallDy / len;
        const ny = wallDx / len;
        const moveDx = pos.x - dragState.startPointer.x;
        const moveDy = pos.y - dragState.startPointer.y;
        const perpOffset = moveDx * nx + moveDy * ny;
        const shiftedA = { x: a0.x + nx * perpOffset, y: a0.y + ny * perpOffset };
        const shiftedB = { x: b0.x + nx * perpOffset, y: b0.y + ny * perpOffset };
        const intA = lineIntersection(orig[prevIdx], a0, shiftedA, shiftedB);
        const intB = lineIntersection(b0, orig[nextIdx], shiftedA, shiftedB);
        if (intA && intB && dist(intA, intB) > 25) {
            vertices[i] = intA;
            vertices[j] = intB;
            updateStats();
            if (selectedWallIdx === i) {
                const newLenM = dist(intA, intB) / pixelsPerMeter;
                document.getElementById('wallLengthInput').value = metersToUnit(newLenM).toFixed(2);
            }
            render();
        }
    } else if (dragState.type === 'opening_move') {
        const op = openings.find(o => o.id === dragState.id);
        if (!op || op.posLocked) return;
        const a = vertices[op.wallIdx];
        const b = vertices[(op.wallIdx + 1) % n];
        const wallLen = dist(a, b);
        const halfT = ((op.widthMeters * pixelsPerMeter) / 2) / wallLen;
        let { t } = pointToSegmentDist(pos, a, b);
        t = Math.max(halfT + 0.02, Math.min(1 - halfT - 0.02, t));
        op.t = t;
        render();
    } else if (dragState.type === 'opening_edge') {
        const op = openings.find(o => o.id === dragState.id);
        if (!op) return;
        const a = vertices[op.wallIdx];
        const b = vertices[(op.wallIdx + 1) % n];
        const wallLen = dist(a, b);
        const { t: pointerT } = pointToSegmentDist(pos, a, b);
        const oldHalfT = ((op.widthMeters * pixelsPerMeter) / 2) / wallLen;
        let tStart = op.t - oldHalfT;
        let tEnd = op.t + oldHalfT;
        if (dragState.side === 'start') {
            tStart = Math.max(0.02, Math.min(tEnd - 0.05, pointerT));
        } else {
            tEnd = Math.min(0.98, Math.max(tStart + 0.05, pointerT));
        }
        const newSpanT = tEnd - tStart;
        op.t = (tStart + tEnd) / 2;
        op.widthMeters = Math.max(0.3, (newSpanT * wallLen) / pixelsPerMeter);
        document.getElementById('openingWidthInput').value = metersToUnit(op.widthMeters).toFixed(2);
        render();
    } else if (dragState.type === 'structure') {
        const st = structures.find(s => s.id === dragState.id);
        if (!st) return;

        let nx = pos.x + dragState.offsetX;
        let ny = pos.y + dragState.offsetY;

        // Snap structure center to room vertices & other structures
        activeGuides = { x: [], y: [] };
        const snapThreshold = 10 / camZoom;

        for (let i = 0; i < n; i++) {
            if (Math.abs(nx - vertices[i].x) < snapThreshold) {
                nx = vertices[i].x;
                if (!activeGuides.x.includes(nx)) activeGuides.x.push(nx);
            }
            if (Math.abs(ny - vertices[i].y) < snapThreshold) {
                ny = vertices[i].y;
                if (!activeGuides.y.includes(ny)) activeGuides.y.push(ny);
            }
        }

        for (const other of structures) {
            if (other.id === st.id) continue;
            if (Math.abs(nx - other.x) < snapThreshold) {
                nx = other.x;
                if (!activeGuides.x.includes(nx)) activeGuides.x.push(nx);
            }
            if (Math.abs(ny - other.y) < snapThreshold) {
                ny = other.y;
                if (!activeGuides.y.includes(ny)) activeGuides.y.push(ny);
            }
        }

        st.x = nx;
        st.y = ny;

        syncStructureOffsetInputs(st);
        render();
    } else if (dragState.type === 'structure_rotate') {
        const st = structures.find(s => s.id === dragState.id);
        if (!st) return;

        // Angle from center to pointer (0° points straight up, matching getStructureRotateHandlePos)
        let deg = Math.atan2(pos.x - st.x, -(pos.y - st.y)) * (180 / Math.PI);
        deg = (deg + 360) % 360;

        // 1. Collect candidate snap angles: 45° grid + every outer wall's parallel & 90° perpendicular angles
        const snapAngles = [];
        for (let k = 0; k < 8; k++) {
            snapAngles.push(k * 45);
        }

        for (let i = 0; i < n; i++) {
            const a = vertices[i];
            const b = vertices[(i + 1) % n];
            const wallDeg = Math.atan2(b.y - a.y, b.x - a.x) * (180 / Math.PI);
            // Add parallel and all 90° perpendicular orientations of this wall
            for (let q = 0; q < 4; q++) {
                snapAngles.push(((wallDeg + q * 90) % 360 + 360) % 360);
            }
        }

        // 2. Find the closest snap angle within a 4° magnetic threshold (handles 359° <-> 1° wrap-around)
        let bestSnap = null;
        let minDiff = 4;
        for (const target of snapAngles) {
            const diff = Math.abs(((deg - target + 540) % 360) - 180);
            if (diff < minDiff) {
                minDiff = diff;
                bestSnap = target;
            }
        }

        if (bestSnap !== null) {
            deg = bestSnap % 360;
        }

        st.angle = deg * (Math.PI / 180);

        // Sync input field live while dragging
        const angleInput = document.getElementById('structAngleInput');
        if (angleInput) {
            angleInput.value = Math.round(deg * 10) / 10;
        }
        syncStructureOffsetInputs(st);
        render();
    } else if (dragState.type === 'annotation') {
        const ann = annotations.find(a => a.id === dragState.id);
        if (!ann) return;
        ann.x = pos.x + dragState.offsetX;
        ann.y = pos.y + dragState.offsetY;
        render();
    } else if (dragState.type === 'radial_pt') {
        const rl = radialLines.find(r => r.id === dragState.id);
        if (!rl) return;

        let target = snapToSurveyPoint(pos);

        // If not snapped to a corner/intersection, also allow snapping onto outer wall edges
        if (target.x === pos.x && target.y === pos.y) {
            const snapTol = 10 / camZoom;
            for (let i = 0; i < n; i++) {
                const seg = pointToSegmentDist(pos, vertices[i], vertices[(i + 1) % n]);
                if (seg.dist < snapTol) {
                    target = seg.proj;
                    break;
                }
            }
        }

        rl[dragState.end] = target;

        const rM = dist(rl.p1, rl.p2) / pixelsPerMeter;
        const titleEl = document.getElementById('radialSheetTitle');
        if (titleEl) titleEl.textContent = `Radial Distance (R ${formatLength(rM)})`;
        const rInput = document.getElementById('radialRadiusInput');
        if (rInput) rInput.value = metersToUnit(rM).toFixed(2);
        render();
    } else if (dragState.type === 'radial_body') {
        const rl = radialLines.find(r => r.id === dragState.id);
        if (!rl) return;
        const dx = pos.x - dragState.startPointer.x;
        const dy = pos.y - dragState.startPointer.y;
        rl.p1 = { x: dragState.origP1.x + dx, y: dragState.origP1.y + dy };
        rl.p2 = { x: dragState.origP2.x + dx, y: dragState.origP2.y + dy };
        render();
    } else if (dragState.type === 'iw_pt') {
        const iw = internalWalls.find(w => w.id === dragState.id);
        if (!iw) return;

        const movingKey = dragState.end;
        const anchorPt = movingKey === 'p1' ? iw.p2 : iw.p1;

        let nx = pos.x + (dragState.offsetX || 0);
        let ny = pos.y + (dragState.offsetY || 0);
        activeGuides = { x: [], y: [] };

        const snapTol = 10 / camZoom;

        // 1. Always evaluate horizontal/vertical alignment guides first (so teal lines stay visible)
        if (Math.abs(nx - anchorPt.x) < snapTol) {
            nx = anchorPt.x;
            activeGuides.x.push(nx);
        }
        if (Math.abs(ny - anchorPt.y) < snapTol) {
            ny = anchorPt.y;
            activeGuides.y.push(ny);
        }
        for (let i = 0; i < n; i++) {
            if (Math.abs(nx - vertices[i].x) < snapTol) {
                nx = vertices[i].x;
                if (!activeGuides.x.includes(nx)) activeGuides.x.push(nx);
            }
            if (Math.abs(ny - vertices[i].y) < snapTol) {
                ny = vertices[i].y;
                if (!activeGuides.y.includes(ny)) activeGuides.y.push(ny);
            }
        }

        // 2. Also snap to outer wall edges (within the finite wall segment) without clearing activeGuides
        for (let i = 0; i < n; i++) {
            const seg = pointToSegmentDist({ x: nx, y: ny }, vertices[i], vertices[(i + 1) % n]);
            if (seg.dist < snapTol) {
                nx = seg.proj.x;
                ny = seg.proj.y;
                break;
            }
        }

        // 3. Snap directly to outer corners if within tolerance
        for (let i = 0; i < n; i++) {
            if (dist({ x: nx, y: ny }, vertices[i]) < snapTol) {
                nx = vertices[i].x;
                ny = vertices[i].y;
                break;
            }
        }

        iw[movingKey] = { x: nx, y: ny };

        const lenM = dist(iw.p1, iw.p2) / pixelsPerMeter;
        const iwInput = document.getElementById('iwLengthInput');
        if (iwInput) iwInput.value = metersToUnit(lenM).toFixed(2);
        render();
    } else if (dragState.type === 'iw_body') {
        const iw = internalWalls.find(w => w.id === dragState.id);
        if (!iw) return;
        const dx = pos.x - dragState.startPointer.x;
        const dy = pos.y - dragState.startPointer.y;
        iw.p1 = { x: dragState.origP1.x + dx, y: dragState.origP1.y + dy };
        iw.p2 = { x: dragState.origP2.x + dx, y: dragState.origP2.y + dy };
        render();
    }

});

function handlePointerEnd(e) {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2 && isPanning) {
        isPanning = false;
    }
    if (isSketching) {
        isSketching = false;
        processSketch(rawStroke);
        rawStroke = [];
        if (vertices.length === 0) {
            document.getElementById('emptyHint').style.display = 'flex';
        }
    }
    if (tappedSameCornerIdx !== null && !movedDuringPointer && pointerDownPos) {
        const wallHit = findHit(pointerDownPos, true);
        if (wallHit && wallHit.type === 'wall') {
            selectedCornerIdx = null;
            selectedOpeningId = null;
            selectedWallIdx = wallHit.idx;
            openWallSheet(wallHit.idx);
            render();
        }
    }
    if (didSaveDragHistory && !movedDuringPointer) {
        HistoryManager.discardLast();
    }
    if (didSaveDragHistory && !dragUnlocked) {
        HistoryManager.discardLast();
    }
    dragUnlocked = false;
    pointerDownScreen = null;

    tappedSameCornerIdx = null;
    dragState = null;
    activeGuides = { x: [], y: [] };
    didSaveDragHistory = false;
    render();
}
canvas.addEventListener('pointerup', handlePointerEnd);
canvas.addEventListener('pointercancel', handlePointerEnd);

// Bottom Open Sheets Logic 
function openWallSheet(idx) {
    const n = vertices.length;
    const nextIdx = (idx + 1) % n;
    const lenM = dist(vertices[idx], vertices[nextIdx]) / pixelsPerMeter;

    // Clear all other active selections & sheets
    selectedStructureId = null;
    selectedIwId = null;
    selectedRadialId = null;
    selectedAnnotationId = null;

    document.getElementById('wallSheetTitle').textContent = `Wall ${idx + 1} (${formatLength(lenM)})`;
    document.getElementById('wallLengthInput').value = metersToUnit(lenM).toFixed(2);

    document.getElementById('extendStartBtn').textContent = `Side A`;
    document.getElementById('extendEndBtn').textContent = `Side B`;

    document.getElementById('openingSheet').classList.remove('open');
    document.getElementById('cornerSheet').classList.remove('open');
    document.getElementById('structureSheet').classList.remove('open');
    document.getElementById('internalWallSheet')?.classList.remove('open');
    document.getElementById('radialSheet')?.classList.remove('open');
    document.getElementById('annotationSheet')?.classList.remove('open');

    document.getElementById('wallSheet').classList.add('open');
}


// svg lock icon
const UNLOCK_ICON_SVG = `
<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
    <path d="M7 11V7a5 5 0 0 1 9.9-1"></path>
</svg>`;

const LOCK_ICON_SVG = `
<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
    <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
</svg>`;

function updateOpeningLockUI(op) {
    const isLocked = Boolean(op.locked);
    const lockBtn = document.getElementById('lockOpeningBtn');
    const widthInput = document.getElementById('openingWidthInput');
    const applyBtn = document.getElementById('applyOpeningWidthBtn');

    lockBtn.innerHTML = isLocked ? LOCK_ICON_SVG : UNLOCK_ICON_SVG;
    lockBtn.classList.toggle('locked', isLocked);
    widthInput.disabled = isLocked;
    applyBtn.disabled = isLocked;
}

function openOpeningSheet(id) {
    const op = openings.find(o => o.id === id);
    if (!op) return;
    const labels = {
        door: 'Swing Door',
        window: 'Window',
        sliding: 'Sliding Door',
        opening: 'Wall Opening'
    };
    selectedStructureId = null;
    selectedIwId = null;
    selectedRadialId = null;
    selectedAnnotationId = null;
    document.getElementById('internalWallSheet')?.classList.remove('open');
    document.getElementById('radialSheet')?.classList.remove('open');
    document.getElementById('annotationSheet')?.classList.remove('open');
    document.getElementById('openingSheetTitle').textContent = labels[op.type] || 'Opening';
    document.getElementById('openingWidthInput').value = metersToUnit(op.widthMeters).toFixed(2);
    document.getElementById('flipDoorBtn').style.display = op.type === 'door' ? 'flex' : 'none';
    updateOpeningLockUI(op);
    document.getElementById('wallSheet').classList.remove('open');
    document.getElementById('cornerSheet').classList.remove('open');
    document.getElementById('openingSheet').classList.add('open');
    document.getElementById('structureSheet').classList.remove('open');

}

document.getElementById('lockOpeningBtn').addEventListener('click', () => {
    const op = openings.find(o => o.id === selectedOpeningId);
    if (!op) return;
    HistoryManager.save();
    op.locked = !op.locked;
    updateOpeningLockUI(op);
    render();
});
function openCornerSheet(idx) {
    selectedStructureId = null;
    selectedIwId = null;
    selectedRadialId = null;
    selectedAnnotationId = null;
    document.getElementById('internalWallSheet')?.classList.remove('open');
    document.getElementById('radialSheet')?.classList.remove('open');
    document.getElementById('annotationSheet')?.classList.remove('open');
    document.getElementById('structureSheet').classList.remove('open');
    document.getElementById('cornerSheetTitle').textContent = `Corner ${idx + 1}`;
    document.getElementById('wallSheet').classList.remove('open');
    document.getElementById('openingSheet').classList.remove('open');
    document.getElementById('cornerSheet').classList.add('open');
    const delBtn = document.getElementById('deleteCornerBtn');
    delBtn.disabled = vertices.length <= 3;
    delBtn.style.opacity = vertices.length <= 3 ? '0.45' : '1';
}
document.getElementById('addCornerAfterBtn').addEventListener('click', () => {
    if (selectedCornerIdx === null) return;
    HistoryManager.save();
    const n = vertices.length;
    const i = selectedCornerIdx;
    const j = (i + 1) % n;
    const newVertex = {
        x: (vertices[i].x + vertices[j].x) / 2,
        y: (vertices[i].y + vertices[j].y) / 2
    };
    vertices.splice(j, 0, newVertex);
    openings.forEach(op => {
        if (op.wallIdx > i) op.wallIdx += 1;
    });
    selectedCornerIdx = j;
    updateStats();
    openCornerSheet(j);
    render();
});
document.getElementById('deleteCornerBtn').addEventListener('click', () => {
    if (selectedCornerIdx === null || vertices.length <= 3) return;
    HistoryManager.save();
    const idx = selectedCornerIdx;
    const oldN = vertices.length;
    const prevWall = (idx - 1 + oldN) % oldN;
    vertices.splice(idx, 1);
    openings = openings
        .filter(op => op.wallIdx !== idx && op.wallIdx !== prevWall)
        .map(op => ({
            ...op,
            wallIdx: op.wallIdx > idx ? op.wallIdx - 1 : op.wallIdx
        }));
    closeSheets();
    updateStats();
    render();
});

function closeSheets() {
    selectedWallIdx = null;
    selectedOpeningId = null;
    selectedCornerIdx = null;
    selectedStructureId = null;
    selectedIwId = null;
    selectedAnnotationId = null;
    selectedRadialId = null;
    document.getElementById('toolPopover')?.classList.remove('open');
    document.getElementById('wallSheet').classList.remove('open');
    document.getElementById('openingSheet').classList.remove('open');
    document.getElementById('cornerSheet').classList.remove('open');
    document.getElementById('structureSheet').classList.remove('open');
    document.getElementById('annotationSheet')?.classList.remove('open');
    document.getElementById('internalWallSheet')?.classList.remove('open');
    document.getElementById('radialSheet')?.classList.remove('open');
    render();
}

document.querySelectorAll('.close-sheet').forEach(btn => {
    btn.addEventListener('click', closeSheets);
});
// Structuresheet handler
function getRoomCenter() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const v of vertices) {
        if (v.x < minX) minX = v.x;
        if (v.y < minY) minY = v.y;
        if (v.x > maxX) maxX = v.x;
        if (v.y > maxY) maxY = v.y;
    }
    return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

function addStructure(kind) {
    if (vertices.length < 3) return;
    HistoryManager.save();
    const center = getRoomCenter();
    const id = 'st_' + Date.now();
    if (kind === 'circle') {
        structures.push({ id, kind: 'circle', x: center.x, y: center.y, diameterM: 0.4 });
    } else {
        structures.push({ id, kind: 'column', x: center.x, y: center.y, widthM: 0.4, depthM: 0.4, angle: 0 });
    }
    closeSheets();
    selectedStructureId = id;
    openStructureSheet(id);
    updateStats();
    render();
}

function openStructureSheet(id) {
    const st = structures.find(s => s.id === id);
    if (!st) return;

    // Clear all other active selections & close previous sheets
    selectedWallIdx = null;
    selectedOpeningId = null;
    selectedCornerIdx = null;
    selectedIwId = null;
    selectedRadialId = null;
    selectedAnnotationId = null;

    document.getElementById('wallSheet')?.classList.remove('open');
    document.getElementById('openingSheet')?.classList.remove('open');
    document.getElementById('cornerSheet')?.classList.remove('open');
    document.getElementById('internalWallSheet')?.classList.remove('open');
    document.getElementById('radialSheet')?.classList.remove('open');
    document.getElementById('annotationSheet')?.classList.remove('open');

    const isCircle = st.kind === 'circle';
    document.getElementById('structureSheetTitle').textContent = isCircle ? 'Circular Column' : 'Column';

    const circleRow = document.getElementById('circleDimRow');
    const rectDimRow = document.getElementById('rectDimRow');
    const rectAngleRow = document.getElementById('rectAngleRow');

    if (circleRow) circleRow.style.display = isCircle ? 'flex' : 'none';
    if (rectDimRow) rectDimRow.style.display = isCircle ? 'none' : 'flex';
    if (rectAngleRow) rectAngleRow.style.display = isCircle ? 'none' : 'flex';

    if (isCircle) {
        const diaInput = document.getElementById('structDiameterInput');
        if (diaInput) diaInput.value = metersToUnit(st.diameterM).toFixed(2);
    } else {
        document.getElementById('structWidthInput').value = metersToUnit(st.widthM).toFixed(2);
        document.getElementById('structDepthInput').value = metersToUnit(st.depthM).toFixed(2);
        const deg = Math.round(((st.angle * 180 / Math.PI) % 360 + 360) % 360);
        document.getElementById('structAngleInput').value = deg;
    }

    syncStructureOffsetInputs(st);
    document.getElementById('structureSheet').classList.add('open');
}

let currentStructureOffsets = [];

function syncStructureOffsetInputs(st) {
    const row = document.getElementById('structOffsetRow');
    if (!row || !st) return;

    currentStructureOffsets = getStructureOffsetLines(st);
    if (currentStructureOffsets.length === 0) {
        row.style.display = 'none';
        return;
    }

    row.style.display = 'flex';
    const [off1, off2] = currentStructureOffsets;

    document.getElementById('structOffset1Label').textContent = `Wall ${off1.wallIdx + 1}`;
    document.getElementById('structOffset1Input').value =
        metersToUnit(off1.distPx / pixelsPerMeter).toFixed(2);

    const input2 = document.getElementById('structOffset2Input');
    if (off2) {
        document.getElementById('structOffset2Label').textContent = `Wall ${off2.wallIdx + 1}`;
        input2.value = metersToUnit(off2.distPx / pixelsPerMeter).toFixed(2);
        input2.disabled = false;
    } else {
        document.getElementById('structOffset2Label').textContent = 'Wall —';
        input2.value = '';
        input2.disabled = true;
    }
}

function applyStructureAngleFromInput() {
    const st = structures.find(s => s.id === selectedStructureId);
    if (!st) return;
    const rawDeg = parseFloat(document.getElementById('structAngleInput').value);
    if (Number.isNaN(rawDeg)) return;

    HistoryManager.save();
    const normDeg = ((rawDeg % 360) + 360) % 360;
    st.angle = normDeg * (Math.PI / 180);
    document.getElementById('structAngleInput').value = Math.round(normDeg * 10) / 10;
    render();
}

// open radial sheet
function openRadialSheet(id) {
    const rl = radialLines.find(r => r.id === id);
    if (!rl) return;
    closeSheets();
    selectedRadialId = id;
    const dM = dist(rl.p1, rl.p2) / pixelsPerMeter;
    document.getElementById('radialSheetTitle').textContent = `Radial Distance (R ${formatLength(dM)})`;
    const rInput = document.getElementById('radialRadiusInput');
    if (rInput) rInput.value = metersToUnit(dM).toFixed(2);
    document.getElementById('radialSheet').classList.add('open');
}

// radial button input system
document.getElementById('applyRadialRadiusBtn')?.addEventListener('click', () => {
    const rl = radialLines.find(r => r.id === selectedRadialId);
    const val = parseFloat(document.getElementById('radialRadiusInput')?.value);
    if (!rl || !val || val <= 0) return;

    HistoryManager.save();
    const targetPx = unitToMeters(val) * pixelsPerMeter;
    const dx = rl.p2.x - rl.p1.x;
    const dy = rl.p2.y - rl.p1.y;
    const currentPx = Math.hypot(dx, dy);

    if (currentPx < 1e-4) {
        rl.p2 = { x: rl.p1.x + targetPx, y: rl.p1.y };
    } else {
        const scale = targetPx / currentPx;
        rl.p2 = {
            x: rl.p1.x + dx * scale,
            y: rl.p1.y + dy * scale
        };
    }

    openRadialSheet(rl.id);
    render();
});

document.getElementById('deleteRadialBtn')?.addEventListener('click', () => {
    HistoryManager.save();
    radialLines = radialLines.filter(r => r.id !== selectedRadialId);
    closeSheets();
});


// new add component tool
const toolPopover = document.getElementById('toolPopover');
document.getElementById('toggleToolMenuBtn').addEventListener('click', () => {
    toolPopover.classList.toggle('open');
});

// 1. Annotation
document.getElementById('toolAnnotationBtn').addEventListener('click', () => {
    toolPopover.classList.remove('open');
    HistoryManager.save();
    const c = getRoomCenter();
    const id = 'ann_' + Date.now();
    annotations.push({ id, x: c.x, y: c.y, text: `Note ${annotations.length + 1}` });
    selectedAnnotationId = id;
    document.getElementById('annotationTextInput').value = `Note ${annotations.length}`;
    closeSheets();
    document.getElementById('annotationSheet').classList.add('open');
    render();
});

// 3. Radial / Intersection Distance
document.getElementById('toolRadialBtn').addEventListener('click', () => {
    toolPopover.classList.remove('open');
    HistoryManager.save();
    const c = getRoomCenter();
    radialLines.push({
        id: 'rad_' + Date.now(),
        p1: { x: vertices[0].x, y: vertices[0].y },
        p2: { x: c.x, y: c.y }
    });
    render();
});

// 4. Circle & Column
document.getElementById('addCircleBtn').addEventListener('click', () => {
    toolPopover.classList.remove('open');
    addStructure('circle');
});
document.getElementById('addColumnBtn').addEventListener('click', () => {
    toolPopover.classList.remove('open');
    addStructure('column');
});

// 5. Endpoint-driven Internal Wall
document.getElementById('addInternalWallBtn').addEventListener('click', () => {
    toolPopover.classList.remove('open');
    HistoryManager.save();
    const c = getRoomCenter();
    const halfPx = 0.75 * pixelsPerMeter;
    const id = 'iw_' + Date.now();
    internalWalls.push({ id, p1: { x: c.x - halfPx, y: c.y }, p2: { x: c.x + halfPx, y: c.y } });
    selectedIwId = id;
    closeSheets();
    document.getElementById('internalWallSheet').classList.add('open');
    render();
});

document.getElementById('applyStructDimBtn').addEventListener('click', () => {
    const st = structures.find(s => s.id === selectedStructureId);
    if (!st) return;
    const wVal = parseFloat(document.getElementById('structWidthInput').value);
    const dVal = parseFloat(document.getElementById('structDepthInput').value);
    if (!wVal || wVal <= 0 || !dVal || dVal <= 0) return;

    HistoryManager.save();
    st.widthM = unitToMeters(wVal);
    st.depthM = unitToMeters(dVal);
    updateStats();
    render();
});

// Dimension structure applier
function applyStructureOffsetsFromInput() {
    const st = structures.find(s => s.id === selectedStructureId);
    if (!st || currentStructureOffsets.length === 0) return;

    const val1 = parseFloat(document.getElementById('structOffset1Input').value);
    const val2 = parseFloat(document.getElementById('structOffset2Input').value);

    const targets = [];
    if (!Number.isNaN(val1) && val1 >= 0 && currentStructureOffsets[0]) {
        targets.push({ line: currentStructureOffsets[0], targetPx: unitToMeters(val1) * pixelsPerMeter });
    }
    if (!Number.isNaN(val2) && val2 >= 0 && currentStructureOffsets[1]) {
        targets.push({ line: currentStructureOffsets[1], targetPx: unitToMeters(val2) * pixelsPerMeter });
    }
    if (targets.length === 0) return;

    HistoryManager.save();

    if (targets.length === 1) {
        // Shift strictly along the single wall's perpendicular normal
        const { line, targetPx } = targets[0];
        const delta = targetPx - line.distPx;
        st.x += line.nx * delta;
        st.y += line.ny * delta;
    } else {
        // Solve exact 2x2 intersection for non-orthogonal/angled walls so setting Wall 2 never shifts Wall 1's offset
        const [t1, t2] = targets;
        const d1 = t1.targetPx - t1.line.distPx;
        const d2 = t2.targetPx - t2.line.distPx;
        const det = t1.line.nx * t2.line.ny - t1.line.ny * t2.line.nx;

        if (Math.abs(det) > 1e-4) {
            const dx = (d1 * t2.line.ny - d2 * t1.line.ny) / det;
            const dy = (t1.line.nx * d2 - t2.line.nx * d1) / det;
            st.x += dx;
            st.y += dy;
        }
    }

    syncStructureOffsetInputs(st);
    render();
}

document.getElementById('applyStructOffsetBtn').addEventListener('click', applyStructureOffsetsFromInput);
document.getElementById('structOffset1Input').addEventListener('change', applyStructureOffsetsFromInput);
document.getElementById('structOffset2Input').addEventListener('change', applyStructureOffsetsFromInput);
document.getElementById('applyStructAngleBtn').addEventListener('click', applyStructureAngleFromInput);
document.getElementById('structAngleInput').addEventListener('change', applyStructureAngleFromInput);
document.getElementById('deleteStructBtn').addEventListener('click', () => {
    HistoryManager.save();
    structures = structures.filter(s => s.id !== selectedStructureId);
    updateStats();
    closeSheets();
});
// Circle Diameter Apply
document.getElementById('applyCircleDimBtn')?.addEventListener('click', () => {
    const st = structures.find(s => s.id === selectedStructureId && s.kind === 'circle');
    const val = parseFloat(document.getElementById('structDiameterInput').value);
    if (!st || !val || val <= 0) return;
    HistoryManager.save();
    st.diameterM = unitToMeters(val);
    updateStats();
    syncStructureOffsetInputs(st);
    render();
});

// Annotation Save & Delete
document.getElementById('saveAnnotationBtn')?.addEventListener('click', () => {
    const ann = annotations.find(a => a.id === selectedAnnotationId);
    if (!ann) return;
    HistoryManager.save();
    ann.text = document.getElementById('annotationTextInput').value.trim();
    closeSheets();
});
document.getElementById('deleteAnnotationBtn')?.addEventListener('click', () => {
    HistoryManager.save();
    annotations = annotations.filter(a => a.id !== selectedAnnotationId);
    closeSheets();
});

// Internal Wall Sheet & Endpoint Extension (reuses Side A / Side B logic)
function openInternalWallSheet(id) {
    const iw = internalWalls.find(w => w.id === id);
    if (!iw) return;
    const lenM = dist(iw.p1, iw.p2) / pixelsPerMeter;
    document.getElementById('iwSheetTitle').textContent = `Internal Wall (${formatLength(lenM)})`;
    document.getElementById('iwLengthInput').value = metersToUnit(lenM).toFixed(2);
    document.getElementById('internalWallSheet').classList.add('open');
}

document.getElementById('iwExtendStartBtn')?.addEventListener('click', () => {
    iwExtendSide = 'start';
    document.getElementById('iwExtendStartBtn').classList.add('active');
    document.getElementById('iwExtendEndBtn').classList.remove('active');
    render();
});
document.getElementById('iwExtendEndBtn')?.addEventListener('click', () => {
    iwExtendSide = 'end';
    document.getElementById('iwExtendEndBtn').classList.add('active');
    document.getElementById('iwExtendStartBtn').classList.remove('active');
    render();
});
document.getElementById('applyIwLengthBtn')?.addEventListener('click', () => {
    const iw = internalWalls.find(w => w.id === selectedIwId);
    const val = parseFloat(document.getElementById('iwLengthInput').value);
    if (!iw || !val || val <= 0) return;
    HistoryManager.save();
    const targetPx = unitToMeters(val) * pixelsPerMeter;
    const currentPx = dist(iw.p1, iw.p2) || 1;
    const scale = targetPx / currentPx;

    if (iwExtendSide === 'end') {
        iw.p2.x = iw.p1.x + (iw.p2.x - iw.p1.x) * scale;
        iw.p2.y = iw.p1.y + (iw.p2.y - iw.p1.y) * scale;
    } else {
        iw.p1.x = iw.p2.x + (iw.p1.x - iw.p2.x) * scale;
        iw.p1.y = iw.p2.y + (iw.p1.y - iw.p2.y) * scale;
    }
    openInternalWallSheet(iw.id);
    render();
});
document.getElementById('deleteIwBtn')?.addEventListener('click', () => {
    HistoryManager.save();
    internalWalls = internalWalls.filter(w => w.id !== selectedIwId);
    closeSheets();
});
// above new funtion ^^^


document.getElementById('applyWallLengthBtn').addEventListener('click', () => {
    if (selectedWallIdx === null) return;
    const inputVal = parseFloat(document.getElementById('wallLengthInput').value);
    if (!inputVal || inputVal <= 0) return;

    HistoryManager.save();
    const targetMeters = unitToMeters(inputVal);
    const n = vertices.length;
    const i = selectedWallIdx;
    const j = (i + 1) % n;
    const currentPx = dist(vertices[i], vertices[j]);

    if (!hasCalibratedScale) {
        pixelsPerMeter = currentPx / targetMeters;
        hasCalibratedScale = true;
    } else {
        const targetPx = targetMeters * pixelsPerMeter;
        const scale = targetPx / currentPx;

        if (wallExtendSide === 'end') {
            // Anchor Corner i, move Corner j
            const dx = vertices[j].x - vertices[i].x;
            const dy = vertices[j].y - vertices[i].y;
            vertices[j].x = vertices[i].x + dx * scale;
            vertices[j].y = vertices[i].y + dy * scale;
        } else {
            // Anchor Corner j, move Corner i
            const dx = vertices[i].x - vertices[j].x;
            const dy = vertices[i].y - vertices[j].y;
            vertices[i].x = vertices[j].x + dx * scale;
            vertices[i].y = vertices[j].y + dy * scale;
        }
    }

    updateStats();
    openWallSheet(i);
    render();
});
document.getElementById('splitWallBtn').addEventListener('click', () => {
    if (selectedWallIdx === null) return;
    HistoryManager.save();
    const n = vertices.length;
    const i = selectedWallIdx;
    const j = (i + 1) % n;
    const mid = {
        x: (vertices[i].x + vertices[j].x) / 2,
        y: (vertices[i].y + vertices[j].y) / 2
    };
    vertices.splice(j, 0, mid);
    openings.forEach(op => {
        if (op.wallIdx > i) op.wallIdx += 1;
    });
    closeSheets();
    updateStats();
    render();
});

// Add Opening Logic
function addOpeningToSelectedWall(type, defaultWidthM) {
    if (selectedWallIdx === null) return;
    HistoryManager.save();
    const id = 'op_' + Date.now();
    openings.push({
        id,
        wallIdx: selectedWallIdx,
        t: 0.5,
        widthMeters: defaultWidthM,
        type,
        flip: 0,
        locked: false,
        posLocked: false   // Locks location along the wall
    });
    selectedOpeningId = id;
    selectedWallIdx = null;
    openOpeningSheet(id);
    render();
}
// post lock logic
function getOpeningPosLockBadgePos(op) {
    const n = vertices.length;
    const a = vertices[op.wallIdx];
    const b = vertices[(op.wallIdx + 1) % n];
    const cx = a.x + (b.x - a.x) * op.t;
    const cy = a.y + (b.y - a.y) * op.t;

    let signedArea = 0;
    for (let k = 0; k < n; k++) {
        const p1 = vertices[k];
        const p2 = vertices[(k + 1) % n];
        signedArea += p1.x * p2.y - p2.x * p1.y;
    }
    const sign = signedArea >= 0 ? 1 : -1;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const outX = (dy / len) * sign;
    const outY = (-dx / len) * sign;
    const offset = 24 / camZoom;

    return { x: cx + outX * offset, y: cy + outY * offset };
}
const OPENING_DEFAULTS = {
    door: 0.9,
    window: 1.2,
    sliding: 1.6,
    opening: 1.2
};
document.getElementById('addOpeningSelect').addEventListener('change', (e) => {
    const type = e.target.value;
    if (!type || !OPENING_DEFAULTS[type]) return;

    addOpeningToSelectedWall(type, OPENING_DEFAULTS[type]);
    e.target.value = ''; // Reset back to "+ Add Opening"
});
document.getElementById('applyOpeningWidthBtn').addEventListener('click', () => {
    if (!selectedOpeningId) return;
    const op = openings.find(o => o.id === selectedOpeningId);
    if (!op || op.locked) return;
    const val = parseFloat(document.getElementById('openingWidthInput').value);
    if (!val || val <= 0) return;
    HistoryManager.save();
    op.widthMeters = unitToMeters(val);
    render();
});
document.getElementById('flipDoorBtn').addEventListener('click', () => {
    const op = openings.find(o => o.id === selectedOpeningId);
    if (op) {
        op.flip = (op.flip + 1) % 4;
        render();
    }
});
document.getElementById('deleteOpeningBtn').addEventListener('click', () => {
    HistoryManager.save();
    openings = openings.filter(o => o.id !== selectedOpeningId);
    closeSheets();
});

// wall extender #####################
let wallExtendSide = 'end'; // 'start' moves vertex[i], 'end' moves vertex[(i + 1) % n]
document.getElementById('extendStartBtn').addEventListener('click', () => {
    wallExtendSide = 'start';
    document.getElementById('extendStartBtn').classList.add('active');
    document.getElementById('extendEndBtn').classList.remove('active');
    render();
});
document.getElementById('extendEndBtn').addEventListener('click', () => {
    wallExtendSide = 'end';
    document.getElementById('extendEndBtn').classList.add('active');
    document.getElementById('extendStartBtn').classList.remove('active');
    render();
});

// top panel sheet
document.getElementById('unitSelect').addEventListener('change', (e) => {
    unit = e.target.value;
    updateStats();
    if (selectedWallIdx !== null) openWallSheet(selectedWallIdx);
    if (selectedStructureId !== null) openStructureSheet(selectedStructureId);
    if (selectedRadialId !== null) openRadialSheet(selectedRadialId);
    render();
});
document.getElementById('clearBtn').addEventListener('click', () => {
    if (vertices.length === 0) return;
    HistoryManager.save();
    vertices = [];
    openings = [];
    structures = [];
    internalWalls = [];
    radialLines = [];
    annotations = [];
    hasCalibratedScale = false;
    pixelsPerMeter = 80;
    camX = 0;
    camY = 0;
    camZoom = 1;
    updateZoomBadge();
    closeSheets();
    document.getElementById('emptyHint').style.display = 'flex';
    updateStructureFab();
    updateStats();
    render();
});

// camera panel sheet
document.getElementById('zoomInBtn').addEventListener('click', () => {
    zoomAtScreenPoint(camZoom * 1.25, { x: width / 2, y: height / 2 });
});
document.getElementById('zoomOutBtn').addEventListener('click', () => {
    zoomAtScreenPoint(camZoom / 1.25, { x: width / 2, y: height / 2 });
});
document.getElementById('fitViewBtn').addEventListener('click', fitView);
const zoomResetBtn = document.getElementById('zoomResetBtn');
if (zoomResetBtn) {
    zoomResetBtn.addEventListener('click', () => {
        zoomAtScreenPoint(1, { x: width / 2, y: height / 2 });
    });
}

// export drawing logic
document.getElementById('exportSelect').addEventListener('change', (e) => {
    const format = e.target.value;
    e.target.value = ''; // Reset back to "Export" label immediately

    if (!format || vertices.length < 3) return;

    const state = {
        vertices,
        openings,
        structures,
        internalWalls,
        // radialLines,
        annotations,
        pixelsPerMeter,
        unit
    };

    if (format === 'png') {
        RoomExporter.shareOrDownloadPNG(state);
    } else if (format === 'pdf') {
        RoomExporter.downloadPDF(state);
    } else if (format === 'dxf') {
        RoomExporter.downloadDXF(state);
    }
});

// Usage anywhere in scripts_MyTfGP.js:
// HistoryManager.save();
// HistoryManager.discardLast(); // useful on pointerup if !movedDuringPointer
HistoryManager.init({
    getState: () => ({
        vertices,
        openings,
        pixelsPerMeter,
        structures,
        internalWalls,
        radialLines,
        annotations,
        hasCalibratedScale
    }),
    setState: (snap) => {
        vertices = snap.vertices;
        openings = snap.openings;
        pixelsPerMeter = snap.pixelsPerMeter;
        hasCalibratedScale = snap.hasCalibratedScale;
        structures = snap.structures || [];
        internalWalls = snap.internalWalls || [];
        radialLines = snap.radialLines || [];
        annotations = snap.annotations || [];

        document.getElementById('emptyHint').style.display = vertices.length === 0 ? 'flex' : 'none';
        updateStructureFab();
        closeSheets();
        updateStats();
        render();
    }
});

// Render Engine
function drawGrid() {
    const step = 25 * camZoom;
    if (step < 6) return;
    const offsetX = ((camX % step) + step) % step;
    const offsetY = ((camY % step) + step) % step;
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = offsetX; x < width; x += step) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
    }
    for (let y = offsetY; y < height; y += step) {
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
    }
    ctx.stroke();
}
function drawAxisGuides() {
    if (activeGuides.x.length === 0 && activeGuides.y.length === 0) return;
    const leftWorld = -camX / camZoom;
    const rightWorld = (width - camX) / camZoom;
    const topWorld = -camY / camZoom;
    const bottomWorld = (height - camY) / camZoom;
    ctx.save();
    ctx.strokeStyle = '#0d9488';
    ctx.lineWidth = 1.5 / camZoom;
    ctx.setLineDash([4 / camZoom, 4 / camZoom]);
    for (const gx of activeGuides.x) {
        ctx.beginPath();
        ctx.moveTo(gx, topWorld);
        ctx.lineTo(gx, bottomWorld);
        ctx.stroke();
    }
    for (const gy of activeGuides.y) {
        ctx.beginPath();
        ctx.moveTo(leftWorld, gy);
        ctx.lineTo(rightWorld, gy);
        ctx.stroke();
    }
    ctx.restore();
}
function drawRightAngleIndicators() {
    const n = vertices.length;
    if (n < 3) return;
    ctx.save();
    ctx.strokeStyle = '#0284c7';
    ctx.fillStyle = 'rgba(2, 132, 199, 0.12)';
    ctx.lineWidth = 1.75 / camZoom;
    const markerSize = 14 / camZoom;
    for (let i = 0; i < n; i++) {
        const curr = vertices[i];
        const prev = vertices[(i - 1 + n) % n];
        const next = vertices[(i + 1) % n];
        const v1x = prev.x - curr.x;
        const v1y = prev.y - curr.y;
        const v2x = next.x - curr.x;
        const v2y = next.y - curr.y;
        const len1 = Math.hypot(v1x, v1y);
        const len2 = Math.hypot(v2x, v2y);
        if (len1 < markerSize * 1.8 || len2 < markerSize * 1.8) continue;
        const u1x = v1x / len1;
        const u1y = v1y / len1;
        const u2x = v2x / len2;
        const u2y = v2y / len2;
        const dot = Math.abs(u1x * u2x + u1y * u2y);
        if (dot < 0.026) {
            const p1 = { x: curr.x + u1x * markerSize, y: curr.y + u1y * markerSize };
            const p2 = { x: p1.x + u2x * markerSize, y: p1.y + u2y * markerSize };
            const p3 = { x: curr.x + u2x * markerSize, y: curr.y + u2y * markerSize };
            ctx.beginPath();
            ctx.moveTo(curr.x, curr.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.lineTo(p3.x, p3.y);
            ctx.closePath();
            ctx.fill();
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.lineTo(p3.x, p3.y);
            ctx.stroke();
        }
    }
    ctx.restore();
}

// lock Icon painter helper
// function drawOpeningLockBadge(x, y) {
//     const r = 10 / camZoom;
//     ctx.save();
//     ctx.translate(x, y);

//     // White circular badge with subtle border
//     ctx.fillStyle = '#ffffff';
//     ctx.strokeStyle = '#dc2626';
//     ctx.lineWidth = 1.6 / camZoom;
//     ctx.beginPath();
//     ctx.arc(0, 0, r, 0, Math.PI * 2);
//     ctx.fill();
//     ctx.stroke();

//     // Padlock body
//     const bw = 7.5 / camZoom;
//     const bh = 5.5 / camZoom;
//     const by = 0.5 / camZoom;
//     ctx.fillStyle = '#dc2626';
//     ctx.beginPath();
//     if (ctx.roundRect) {
//         ctx.roundRect(-bw / 2, by, bw, bh, 1.2 / camZoom);
//     } else {
//         ctx.rect(-bw / 2, by, bw, bh);
//     }
//     ctx.fill();

//     // Padlock shackle
//     const sr = 2.3 / camZoom;
//     ctx.strokeStyle = '#dc2626';
//     ctx.lineWidth = 1.5 / camZoom;
//     ctx.beginPath();
//     ctx.arc(0, by, sr, Math.PI, 0, false);
//     ctx.stroke();

//     ctx.restore();
// }
// draw Poslock
function drawOpeningPosLockBadge(x, y, isLocked) {
    const r = 13 / camZoom;
    const color = isLocked ? '#dc2626' : '#475569';

    ctx.save();
    ctx.translate(x, y);

    // Circular pill button
    ctx.fillStyle = isLocked ? '#fef2f2' : '#ffffff';
    ctx.strokeStyle = isLocked ? '#dc2626' : '#cbd5e1';
    ctx.lineWidth = 1.6 / camZoom;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Padlock body
    const bw = 9 / camZoom;
    const bh = 6.5 / camZoom;
    const by = 0.5 / camZoom;
    ctx.fillStyle = color;
    ctx.beginPath();
    if (ctx.roundRect) {
        ctx.roundRect(-bw / 2, by, bw, bh, 1.4 / camZoom);
    } else {
        ctx.rect(-bw / 2, by, bw, bh);
    }
    ctx.fill();

    // Padlock shackle (open when unlocked, closed when locked)
    const sr = 2.7 / camZoom;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6 / camZoom;
    ctx.beginPath();
    if (isLocked) {
        ctx.arc(0, by, sr, Math.PI, 0, false);
    } else {
        ctx.arc(0, by - 1.2 / camZoom, sr, Math.PI, -0.25, false);
    }
    ctx.stroke();

    ctx.restore();
}

// Returns the 4 world-space corners of a rotated structure
function getStructureCorners(st) {
    if (st.kind === 'circle') {
        const r = (st.diameterM * pixelsPerMeter) / 2;
        return [
            { x: st.x, y: st.y - r },
            { x: st.x + r, y: st.y },
            { x: st.x, y: st.y + r },
            { x: st.x - r, y: st.y }
        ];
    }

    const hw = (st.widthM * pixelsPerMeter) / 2;
    const hd = (st.depthM * pixelsPerMeter) / 2;
    const cos = Math.cos(st.angle);
    const sin = Math.sin(st.angle);

    const localCorners = [
        { x: -hw, y: -hd },
        { x: hw, y: -hd },
        { x: hw, y: hd },
        { x: -hw, y: hd }
    ];

    return localCorners.map(c => ({
        x: st.x + c.x * cos - c.y * sin,
        y: st.y + c.x * sin + c.y * cos
    }));
}

// Compute the 2 nearest perpendicular wall offset vectors from a structure's outer face
function getStructureOffsetLines(st) {
    const n = vertices.length;
    if (n < 3) return [];

    const corners = getStructureCorners(st);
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
            wallIdx: i,
            start: startPt,
            end: endPt,
            distPx: minCornerDist,
            ux,
            uy,
            nx: nx * sideSign,
            ny: ny * sideSign
        });
    }

    candidates.sort((a, b) => a.distPx - b.distPx);
    const activeLines = [];
    for (const cand of candidates) {
        const isParallel = activeLines.some(
            ex => Math.abs(ex.nx * cand.nx + ex.ny * cand.ny) > 0.85
        );
        if (!isParallel) activeLines.push(cand);
        if (activeLines.length === 2) break;
    }

    return activeLines;
}

// Draw live 90°-perpendicular offset lines from the structure's closest outer face to the 2 nearest walls
function drawStructureOffsets(st) {
    const n = vertices.length;
    if (n < 3) return;

    const corners = getStructureCorners(st);
    const candidates = [];

    for (let i = 0; i < n; i++) {
        const a = vertices[i];
        const b = vertices[(i + 1) % n];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const wallLen = Math.hypot(dx, dy);
        if (wallLen < 1) continue;

        // Unit direction along wall (ux, uy) and perpendicular unit normal (nx, ny)
        const ux = dx / wallLen;
        const uy = dy / wallLen;
        const nx = -uy;
        const ny = ux;

        // Check where the structure's center projects onto this infinite wall line
        const centerProj = ((st.x - a.x) * ux + (st.y - a.y) * uy) / wallLen;
        if (centerProj < 0 || centerProj > 1) continue; // Only measure walls directly facing the structure

        // Signed distance from wall to structure center
        const centerSignedDist = (st.x - a.x) * nx + (st.y - a.y) * ny;
        const sideSign = centerSignedDist >= 0 ? 1 : -1;

        // Find the structure corner(s) closest to this wall along its perpendicular normal
        let minCornerDist = Infinity;
        for (const c of corners) {
            const d = ((c.x - a.x) * nx + (c.y - a.y) * ny) * sideSign;
            if (d < minCornerDist) minCornerDist = d;
        }

        // Ignore walls overlapping/touching the structure
        if (minCornerDist <= 1) continue;

        // Average all closest corners (if an edge is parallel to the wall, this centers the line on that face!)
        const closestCorners = corners.filter(c => {
            const d = ((c.x - a.x) * nx + (c.y - a.y) * ny) * sideSign;
            return Math.abs(d - minCornerDist) < 1.5;
        });

        const startPt = {
            x: closestCorners.reduce((sum, c) => sum + c.x, 0) / closestCorners.length,
            y: closestCorners.reduce((sum, c) => sum + c.y, 0) / closestCorners.length
        };

        // Drop a strict 90° perpendicular line from startPt onto the wall segment
        const endPt = {
            x: startPt.x - nx * sideSign * minCornerDist,
            y: startPt.y - ny * sideSign * minCornerDist
        };

        candidates.push({
            start: startPt,
            end: endPt,
            distPx: minCornerDist,
            ux,
            uy,
            nx: nx * sideSign,
            ny: ny * sideSign
        });
    }

    // Sort shortest first, and pick up to 2 walls with distinct angles (so parallel opposite walls aren't both shown)
    candidates.sort((a, b) => a.distPx - b.distPx);
    // const activeLines = [];
    const activeLines = getStructureOffsetLines(st);
    for (const cand of candidates) {
        const isParallelToExisting = activeLines.some(
            ex => Math.abs(ex.nx * cand.nx + ex.ny * cand.ny) > 0.85
        );
        if (!isParallelToExisting) {
            activeLines.push(cand);
        }
        if (activeLines.length === 2) break;
    }

    ctx.save();
    ctx.strokeStyle = '#d97706';
    ctx.lineWidth = 1.5 / camZoom;
    ctx.font = `600 ${11 / camZoom}px -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (const line of activeLines) {
        // Dashed perpendicular offset line
        ctx.setLineDash([4 / camZoom, 4 / camZoom]);
        ctx.beginPath();
        ctx.moveTo(line.start.x, line.start.y);
        ctx.lineTo(line.end.x, line.end.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Perpendicular tick mark flush against the angled wall
        const tick = 4.5 / camZoom;
        ctx.beginPath();
        ctx.moveTo(line.end.x - line.ux * tick, line.end.y - line.uy * tick);
        ctx.lineTo(line.end.x + line.ux * tick, line.end.y + line.uy * tick);
        ctx.stroke();

        // Dimension pill label centered on the line
        const label = formatLength(line.distPx / pixelsPerMeter);
        const midX = (line.start.x + line.end.x) / 2;
        const midY = (line.start.y + line.end.y) / 2;
        const textW = ctx.measureText(label).width;
        const padX = 5 / camZoom;
        const boxH = 16 / camZoom;

        ctx.fillStyle = '#fffbeb';
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 1 / camZoom;
        ctx.beginPath();
        if (ctx.roundRect) {
            ctx.roundRect(midX - textW / 2 - padX, midY - boxH / 2, textW + padX * 2, boxH, 4 / camZoom);
        } else {
            ctx.rect(midX - textW / 2 - padX, midY - boxH / 2, textW + padX * 2, boxH);
        }
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#b45309';
        ctx.fillText(label, midX, midY);
    }

    ctx.restore();
}

function render() {
    ctx.clearRect(0, 0, width, height);
    drawGrid();
    ctx.save();
    ctx.translate(camX, camY);
    ctx.scale(camZoom, camZoom);
    // Render active freehand stroke
    if (isSketching && rawStroke.length > 1) {
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 3.5 / camZoom;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash([6 / camZoom, 6 / camZoom]);
        ctx.beginPath();
        ctx.moveTo(rawStroke[0].x, rawStroke[0].y);
        for (let i = 1; i < rawStroke.length; i++) {
            ctx.lineTo(rawStroke[i].x, rawStroke[i].y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
        return;
    }
    const n = vertices.length;
    if (n < 3) {
        ctx.restore();
        return;
    }
    // Room floor fill
    ctx.fillStyle = 'rgba(37, 99, 235, 0.06)';
    ctx.beginPath();
    ctx.moveTo(vertices[0].x, vertices[0].y);
    for (let i = 1; i < n; i++) ctx.lineTo(vertices[i].x, vertices[i].y);
    ctx.closePath();
    ctx.fill();
    drawRightAngleIndicators();
    drawAxisGuides();
    // Walls
    let signedArea = 0;
    for (let k = 0; k < n; k++) {
        const p1 = vertices[k];
        const p2 = vertices[(k + 1) % n];
        signedArea += p1.x * p2.y - p2.x * p1.y;
    }
    const sign = signedArea >= 0 ? 1 : -1;
    for (let i = 0; i < n; i++) {
        const a = vertices[i];
        const b = vertices[(i + 1) % n];
        const isSelected = selectedWallIdx === i;
        ctx.strokeStyle = isSelected ? '#2563eb' : '#0f172a';
        ctx.lineWidth = (isSelected ? 7 : 6) / camZoom;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        const outX = (dy / len) * sign;
        const outY = (-dx / len) * sign;
        const lenM = len / pixelsPerMeter;
        const label = formatLength(lenM);
        ctx.font = `600 ${13 / camZoom}px -apple-system, sans-serif`;
        const textWidth = ctx.measureText(label).width;
        const baseGap = 14 / camZoom;
        const labelX = midX + outX * (baseGap + textWidth / 2);
        const labelY = midY + outY * (baseGap + 6 / camZoom);
        ctx.fillStyle = isSelected ? '#2563eb' : '#334155';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, labelX, labelY);
        if (isSelected) {
            const h = getWallHandlePos(i);
            const handleR = 18 / camZoom;
            ctx.fillStyle = '#2563eb';
            ctx.beginPath();
            ctx.arc(h.x, h.y, handleR, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.fillStyle = '#ffffff';
            ctx.lineWidth = 2 / camZoom;
            ctx.lineCap = 'round';
            const r = 7 / camZoom;
            ctx.beginPath();
            ctx.moveTo(h.x - r, h.y);
            ctx.lineTo(h.x + r, h.y);
            ctx.moveTo(h.x, h.y - r);
            ctx.lineTo(h.x, h.y + r);
            ctx.stroke();
            const arr = 3 / camZoom;
            const pad = 1 / camZoom;
            ctx.beginPath();
            ctx.moveTo(h.x, h.y - r - pad); ctx.lineTo(h.x - arr, h.y - r + arr); ctx.lineTo(h.x + arr, h.y - r + arr);
            ctx.moveTo(h.x, h.y + r + pad); ctx.lineTo(h.x - arr, h.y + r - arr); ctx.lineTo(h.x + arr, h.y + r - arr);
            ctx.moveTo(h.x - r - pad, h.y); ctx.lineTo(h.x - r + arr, h.y - arr); ctx.lineTo(h.x - r + arr, h.y + arr);
            ctx.moveTo(h.x + r + pad, h.y); ctx.lineTo(h.x + r - arr, h.y - arr); ctx.lineTo(h.x + r - arr, h.y + arr);
            ctx.fill();
        }
    }
    // Openings
    for (const op of openings) {
        const a = vertices[op.wallIdx];
        const b = vertices[(op.wallIdx + 1) % n];
        const wallLen = dist(a, b);
        const angle = Math.atan2(b.y - a.y, b.x - a.x);
        const spanPx = Math.min(wallLen * 0.9, op.widthMeters * pixelsPerMeter);
        const cx = a.x + (b.x - a.x) * op.t;
        const cy = a.y + (b.y - a.y) * op.t;
        const isSel = selectedOpeningId === op.id;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle);
        const gapH = 10 / camZoom;
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(-spanPx / 2, -gapH / 2, spanPx, gapH);
        if (op.type === 'window') {
            ctx.strokeStyle = isSel ? '#2563eb' : '#0284c7';
            ctx.lineWidth = 2 / camZoom;
            ctx.strokeRect(-spanPx / 2, -4 / camZoom, spanPx, 8 / camZoom);
            ctx.beginPath();
            ctx.moveTo(-spanPx / 2, 0);
            ctx.lineTo(spanPx / 2, 0);
            ctx.stroke();
        } else if (op.type === 'door') {
            const dirX = (op.flip % 2 === 0) ? 1 : -1;
            const dirY = (op.flip < 2) ? 1 : -1;
            const hingeX = -dirX * (spanPx / 2);
            ctx.strokeStyle = isSel ? '#2563eb' : '#d97706';
            ctx.lineWidth = 2.5 / camZoom;
            ctx.beginPath();
            ctx.moveTo(hingeX, 0);
            ctx.lineTo(hingeX, dirY * spanPx);
            ctx.stroke();
            ctx.setLineDash([4 / camZoom, 4 / camZoom]);
            ctx.lineWidth = 1.5 / camZoom;
            ctx.beginPath();
            ctx.arc(
                hingeX,
                0,
                spanPx,
                dirY > 0 ? (dirX > 0 ? 0 : Math.PI / 2) : (dirX > 0 ? -Math.PI / 2 : Math.PI),
                dirY > 0 ? (dirX > 0 ? Math.PI / 2 : Math.PI) : (dirX > 0 ? 0 : 1.5 * Math.PI)
            );
            ctx.stroke();
            ctx.setLineDash([]);
        } else if (op.type === 'sliding') {
            ctx.strokeStyle = isSel ? '#2563eb' : '#0d9488';
            ctx.lineWidth = 2.5 / camZoom;
            ctx.beginPath();
            ctx.moveTo(-spanPx / 2, -2 / camZoom);
            ctx.lineTo(spanPx * 0.1, -2 / camZoom);
            ctx.moveTo(-spanPx * 0.1, 2 / camZoom);
            ctx.lineTo(spanPx / 2, 2 / camZoom);
            ctx.stroke();
        } else if (op.type === 'opening') {
            ctx.strokeStyle = isSel ? '#2563eb' : '#64748b';
            ctx.lineWidth = 2 / camZoom;
            ctx.setLineDash([4 / camZoom, 4 / camZoom]);
            ctx.beginPath();
            ctx.moveTo(-spanPx / 2, -3 / camZoom);
            ctx.lineTo(spanPx / 2, -3 / camZoom);
            ctx.moveTo(-spanPx / 2, 3 / camZoom);
            ctx.lineTo(spanPx / 2, 3 / camZoom);
            ctx.stroke();
            ctx.setLineDash([]);
        }
        if (isSel && !op.locked) {
            ctx.fillStyle = '#2563eb';
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2 / camZoom;
            [-spanPx / 2, spanPx / 2].forEach(hx => {
                ctx.beginPath();
                ctx.arc(hx, 0, 7 / camZoom, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
            });
        }
        ctx.restore();

        if (isSel) {
            const badgePos = getOpeningPosLockBadgePos(op);
            drawOpeningPosLockBadge(badgePos.x, badgePos.y, Boolean(op.posLocked));

        }
    }

    // Internal Structure (Columns & Circles)
    for (const st of structures) {
        const isSel = selectedStructureId === st.id;
        ctx.save();
        ctx.translate(st.x, st.y);

        if (st.kind === 'circle') {
            const rPx = (st.diameterM * pixelsPerMeter) / 2;
            ctx.fillStyle = isSel ? '#2563eb' : '#0f172a';
            ctx.beginPath();
            ctx.arc(0, 0, rPx, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = isSel ? '#93c5fd' : '#ffffff';
            ctx.lineWidth = 1.5 / camZoom;
            ctx.stroke();
        } else {
            const wPx = st.widthM * pixelsPerMeter;
            const dPx = st.depthM * pixelsPerMeter;
            ctx.rotate(st.angle);

            ctx.fillStyle = isSel ? '#2563eb' : '#0f172a';
            ctx.fillRect(-wPx / 2, -dPx / 2, wPx, dPx);

            ctx.strokeStyle = isSel ? '#93c5fd' : '#ffffff';
            ctx.lineWidth = 1.5 / camZoom;
            ctx.strokeRect(-wPx / 2, -dPx / 2, wPx, dPx);

            // Rotation handle for rectangular columns
            if (isSel) {
                const stemEnd = -dPx / 2 - 28 / camZoom;
                const knobR = 13 / camZoom;

                ctx.strokeStyle = '#2563eb';
                ctx.lineWidth = 2 / camZoom;
                ctx.beginPath();
                ctx.moveTo(0, -dPx / 2);
                ctx.lineTo(0, stemEnd);
                ctx.stroke();

                ctx.fillStyle = '#2563eb';
                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = 2 / camZoom;
                ctx.beginPath();
                ctx.arc(0, stemEnd, knobR, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();

                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = 1.6 / camZoom;
                ctx.beginPath();
                ctx.arc(0, stemEnd, 5.5 / camZoom, -Math.PI * 0.75, Math.PI * 0.45);
                ctx.stroke();
            }
        }
        ctx.restore();
    }

    if (selectedStructureId) {
        const selStruct = structures.find(s => s.id === selectedStructureId);
        if (selStruct) {
            drawStructureOffsets(selStruct);
        }
    }

    // Endpoint-Adjustable Internal Walls
    // Endpoint-Adjustable Internal Walls
    for (const iw of internalWalls) {
        const isSel = selectedIwId === iw.id;
        ctx.strokeStyle = isSel ? '#2563eb' : '#334155';
        ctx.lineWidth = (isSel ? 6 : 5) / camZoom;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(iw.p1.x, iw.p1.y);
        ctx.lineTo(iw.p2.x, iw.p2.y);
        ctx.stroke();

        // Midpoint length label
        const midX = (iw.p1.x + iw.p2.x) / 2;
        const midY = (iw.p1.y + iw.p2.y) / 2;
        const lenM = dist(iw.p1, iw.p2) / pixelsPerMeter;
        ctx.font = `600 ${12 / camZoom}px -apple-system, sans-serif`;
        ctx.fillStyle = isSel ? '#2563eb' : '#475569';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(formatLength(lenM), midX, midY - 8 / camZoom);

        // Endpoint nodes & 4-way floating handles when selected
        // Endpoint nodes & active 4-way floating handle when selected
        if (isSel) {
            ['p1', 'p2'].forEach((key, idx) => {
                const pt = iw[key];
                const isActiveEnd = (iwExtendSide === 'start' && key === 'p1') ||
                    (iwExtendSide === 'end' && key === 'p2');

                // Label A / B
                ctx.fillStyle = isActiveEnd ? '#d9460f' : '#475569';
                ctx.font = `700 ${11 / camZoom}px -apple-system, sans-serif`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'bottom';
                ctx.fillText(idx === 0 ? 'A' : 'B', pt.x, pt.y - 12 / camZoom);

                if (isActiveEnd) {
                    // Active moving endpoint: halo + orange dot + 4-way floating handle
                    ctx.fillStyle = 'rgba(217, 70, 15, 0.22)';
                    ctx.beginPath();
                    ctx.arc(pt.x, pt.y, 14 / camZoom, 0, Math.PI * 2);
                    ctx.fill();

                    ctx.fillStyle = '#d9460f';
                    ctx.beginPath();
                    ctx.arc(pt.x, pt.y, 8 / camZoom, 0, Math.PI * 2);
                    ctx.fill();

                    const h = getIwEndpointHandlePos(iw, key);
                    ctx.fillStyle = '#d9460f';
                    ctx.beginPath();
                    ctx.arc(h.x, h.y, 18 / camZoom, 0, Math.PI * 2);
                    ctx.fill();

                    ctx.strokeStyle = '#ffffff';
                    ctx.fillStyle = '#ffffff';
                    ctx.lineWidth = 2 / camZoom;
                    ctx.lineCap = 'round';
                    const r = 7 / camZoom;
                    ctx.beginPath();
                    ctx.moveTo(h.x - r, h.y);
                    ctx.lineTo(h.x + r, h.y);
                    ctx.moveTo(h.x, h.y - r);
                    ctx.lineTo(h.x, h.y + r);
                    ctx.stroke();

                    const arr = 3 / camZoom;
                    const pad = 1 / camZoom;
                    ctx.beginPath();
                    ctx.moveTo(h.x, h.y - r - pad); ctx.lineTo(h.x - arr, h.y - r + arr); ctx.lineTo(h.x + arr, h.y - r + arr);
                    ctx.moveTo(h.x, h.y + r + pad); ctx.lineTo(h.x - arr, h.y + r - arr); ctx.lineTo(h.x + arr, h.y + r - arr);
                    ctx.moveTo(h.x - r - pad, h.y); ctx.lineTo(h.x - r + arr, h.y - arr); ctx.lineTo(h.x - r + arr, h.y + arr);
                    ctx.moveTo(h.x + r + pad, h.y); ctx.lineTo(h.x + r - arr, h.y - arr); ctx.lineTo(h.x + r - arr, h.y + arr);
                    ctx.fill();
                } else {
                    // Anchored endpoint: clean white/slate dot
                    ctx.fillStyle = '#ffffff';
                    ctx.strokeStyle = '#334155';
                    ctx.lineWidth = 2.5 / camZoom;
                    ctx.beginPath();
                    ctx.arc(pt.x, pt.y, 7 / camZoom, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.stroke();
                }
            });
        }

    }


    // Radial / Intersection Distance (Center = p1, Perimeter = p2)
    for (const rl of radialLines) {
        const isSel = selectedRadialId === rl.id;
        const rPx = dist(rl.p1, rl.p2);

        ctx.save();

        // 1. Dotted perimeter circle centered at p1
        if (rPx > 1) {
            ctx.strokeStyle = isSel ? 'rgba(37, 99, 235, 0.55)' : 'rgba(13, 148, 136, 0.45)';
            ctx.lineWidth = (isSel ? 2 : 1.5) / camZoom;
            ctx.setLineDash([3 / camZoom, 5 / camZoom]);
            ctx.beginPath();
            ctx.arc(rl.p1.x, rl.p1.y, rPx, 0, Math.PI * 2);
            ctx.stroke();
        }

        // 2. Dashed radius line from center (p1) to perimeter (p2)
        ctx.strokeStyle = isSel ? '#2563eb' : '#0d9488';
        ctx.lineWidth = 2 / camZoom;
        ctx.setLineDash([5 / camZoom, 4 / camZoom]);
        ctx.beginPath();
        ctx.moveTo(rl.p1.x, rl.p1.y);
        ctx.lineTo(rl.p2.x, rl.p2.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // 3. Center point (p1: double-ring target) & Perimeter point (p2: grab dot)
        ctx.fillStyle = isSel ? '#2563eb' : '#0d9488';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8 / camZoom;

        // Center (p1)
        ctx.beginPath();
        ctx.arc(rl.p1.x, rl.p1.y, 7 / camZoom, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(rl.p1.x, rl.p1.y, 11 / camZoom, 0, Math.PI * 2);
        ctx.strokeStyle = isSel ? '#2563eb' : '#0d9488';
        ctx.lineWidth = 1.2 / camZoom;
        ctx.stroke();

        // Perimeter (p2)
        ctx.fillStyle = isSel ? '#2563eb' : '#0d9488';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8 / camZoom;
        ctx.beginPath();
        ctx.arc(rl.p2.x, rl.p2.y, 6.5 / camZoom, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // 4. Midpoint radius pill label
        const midX = (rl.p1.x + rl.p2.x) / 2;
        const midY = (rl.p1.y + rl.p2.y) / 2;
        const label = `R ${formatLength(rPx / pixelsPerMeter)}`;
        ctx.font = `700 ${11 / camZoom}px -apple-system, sans-serif`;
        const textW = ctx.measureText(label).width;
        const padX = 6 / camZoom;
        const boxH = 18 / camZoom;

        ctx.fillStyle = isSel ? '#eff6ff' : '#f0fdfa';
        ctx.strokeStyle = isSel ? '#2563eb' : '#0d9488';
        ctx.lineWidth = 1.2 / camZoom;
        ctx.beginPath();
        if (ctx.roundRect) {
            ctx.roundRect(midX - textW / 2 - padX, midY - boxH / 2, textW + padX * 2, boxH, 5 / camZoom);
        } else {
            ctx.rect(midX - textW / 2 - padX, midY - boxH / 2, textW + padX * 2, boxH);
        }
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = isSel ? '#1d4ed8' : '#0f766e';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, midX, midY);

        ctx.restore();
    }

    // Survey Annotations
    annotations.forEach((ann, index) => {
        const isSel = selectedAnnotationId === ann.id;
        const r = 11 / camZoom;
        ctx.save();

        // Pin circle
        ctx.fillStyle = isSel ? '#2563eb' : '#7c3aed';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2 / camZoom;
        ctx.beginPath();
        ctx.arc(ann.x, ann.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Pin number
        ctx.fillStyle = '#ffffff';
        ctx.font = `700 ${11 / camZoom}px -apple-system, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${index + 1}`, ann.x, ann.y);

        // Callout text tag next to pin
        if (ann.text) {
            ctx.font = `600 ${12 / camZoom}px -apple-system, sans-serif`;
            const tw = ctx.measureText(ann.text).width;
            const tx = ann.x + r + 6 / camZoom;
            const ty = ann.y;

            ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
            ctx.strokeStyle = isSel ? '#2563eb' : '#cbd5e1';
            ctx.lineWidth = 1 / camZoom;
            ctx.beginPath();
            if (ctx.roundRect) {
                ctx.roundRect(tx - 4 / camZoom, ty - 10 / camZoom, tw + 8 / camZoom, 20 / camZoom, 4 / camZoom);
            } else {
                ctx.rect(tx - 4 / camZoom, ty - 10 / camZoom, tw + 8 / camZoom, 20 / camZoom);
            }
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = '#1e293b';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(ann.text, tx, ty);
        }
        ctx.restore();
    });

    // Corner Nodes
    for (let i = 0; i < n; i++) {
        const v = vertices[i];
        const isCornerSel = selectedCornerIdx === i;
        const isMovingCorner = selectedWallIdx !== null && (
            (wallExtendSide === 'start' && i === selectedWallIdx) ||
            (wallExtendSide === 'end' && i === (selectedWallIdx + 1) % n)
        );
        if (isCornerSel || isMovingCorner) {
            ctx.fillStyle = 'rgba(217, 70, 15, 0.22)';
            ctx.beginPath();
            ctx.arc(v.x, v.y, 14 / camZoom, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#d9460f';
            ctx.beginPath();
            ctx.arc(v.x, v.y, 8 / camZoom, 0, Math.PI * 2);
            ctx.fill();
            const h = getCornerHandlePos(i);
            ctx.fillStyle = '#d9460f';
            ctx.beginPath();
            ctx.arc(h.x, h.y, 18 / camZoom, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.fillStyle = '#ffffff';
            ctx.lineWidth = 2 / camZoom;
            ctx.lineCap = 'round';
            const r = 7 / camZoom;
            ctx.beginPath();
            ctx.moveTo(h.x - r, h.y);
            ctx.lineTo(h.x + r, h.y);
            ctx.moveTo(h.x, h.y - r);
            ctx.lineTo(h.x, h.y + r);
            ctx.stroke();
            const arr = 3 / camZoom;
            const pad = 1 / camZoom;
            ctx.beginPath();
            ctx.moveTo(h.x, h.y - r - pad); ctx.lineTo(h.x - arr, h.y - r + arr); ctx.lineTo(h.x + arr, h.y - r + arr);
            ctx.moveTo(h.x, h.y + r + pad); ctx.lineTo(h.x - arr, h.y + r - arr); ctx.lineTo(h.x + arr, h.y + r - arr);
            ctx.moveTo(h.x - r - pad, h.y); ctx.lineTo(h.x - r + arr, h.y - arr); ctx.lineTo(h.x - r + arr, h.y + arr);
            ctx.moveTo(h.x + r + pad, h.y); ctx.lineTo(h.x + r - arr, h.y - arr); ctx.lineTo(h.x + r - arr, h.y + arr);
            ctx.fill();
        } else {
            ctx.fillStyle = '#ffffff';
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 2.5 / camZoom;
            ctx.beginPath();
            ctx.arc(v.x, v.y, 7 / camZoom, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        }
    }

    ctx.restore();
}