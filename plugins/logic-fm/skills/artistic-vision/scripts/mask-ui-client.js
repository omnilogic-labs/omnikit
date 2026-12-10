(() => {
  "use strict";

  const REGION_COLORS = [
    { hex: "#ff3b5c", rgb: [255, 59, 92] },
    { hex: "#00c2ff", rgb: [0, 194, 255] },
    { hex: "#ffb020", rgb: [255, 176, 32] },
    { hex: "#22d36b", rgb: [34, 211, 107] },
    { hex: "#b366ff", rgb: [179, 102, 255] },
    { hex: "#ff6ec7", rgb: [255, 110, 199] },
  ];

  const MAX_HISTORY = 40;
  const EDT_INF = 1e20;

  const token = document.querySelector('meta[name="mask-ui-token"]')?.getAttribute("content") ?? "";

  // DOM references
  const stageInner = document.getElementById("stage-inner");
  const stageCanvas = document.getElementById("stage-canvas");
  const stageCtx = stageCanvas.getContext("2d");

  const imageTitleEl = document.getElementById("image-title");
  const imageDimsEl = document.getElementById("image-dims");
  const imageWarnEl = document.getElementById("image-warn");
  const initialMaskBanner = document.getElementById("initial-mask-banner");
  const regionsListEl = document.getElementById("regions-list");
  const outputPreviewEl = document.getElementById("output-preview");
  const formErrorEl = document.getElementById("form-error");

  const brushSizeInput = document.getElementById("brush-size");
  const brushSizeVal = document.getElementById("brush-size-val");
  const edgeExpandInput = document.getElementById("edge-expand");
  const edgeExpandVal = document.getElementById("edge-expand-val");
  const overlayOpacityInput = document.getElementById("overlay-opacity");
  const overlayOpacityVal = document.getElementById("overlay-opacity-val");
  const zoomReadoutEl = document.getElementById("zoom-readout");

  const btnUndo = document.getElementById("btn-undo");
  const btnRedo = document.getElementById("btn-redo");
  const btnInvert = document.getElementById("btn-invert");
  const btnClear = document.getElementById("btn-clear");
  const btnToggleOverlay = document.getElementById("btn-toggle-overlay");
  const btnZoomOut = document.getElementById("btn-zoom-out");
  const btnZoomIn = document.getElementById("btn-zoom-in");
  const btnZoomFit = document.getElementById("btn-zoom-fit");
  const btnZoom100 = document.getElementById("btn-zoom-100");
  const btnAddRegion = document.getElementById("btn-add-region");
  const btnSubmit = document.getElementById("btn-submit");
  const btnCancel = document.getElementById("btn-cancel");
  const toolButtons = [...document.querySelectorAll(".tool-btn")];

  const doneBanner = document.getElementById("done-banner");
  const doneBadge = document.getElementById("done-badge");
  const doneTitle = document.getElementById("done-title");
  const doneSubtitle = document.getElementById("done-subtitle");
  const doneDetails = document.getElementById("done-details");

  // Application state
  let meta = null;
  let baseImg = null;
  let imgW = 1;
  let imgH = 1;
  let zoom = 1;
  let tool = "brush"; // "brush" | "erase" | "box" | "lasso"
  let brushSize = 40;
  let overlayOpacity = 0.48;
  let showOverlay = true;
  let submitting = false;
  let finished = false;
  let nextRegionId = 1;

  /** @type {Array<{id:number, color:{hex:string,rgb:number[]}, canvas:HTMLCanvasElement, ctx:CanvasRenderingContext2D, dilatedCanvas:HTMLCanvasElement|null, expandPx:number, prompt:string, undoStack:ImageData[], redoStack:ImageData[], maskedPixels:number}>} */
  const regions = [];
  let activeRegionId = null;

  // Shared offscreen scratch canvas for color tinting
  const scratchCanvas = document.createElement("canvas");
  const scratchCtx = scratchCanvas.getContext("2d");

  // Active pointer interaction state
  let isSpaceHeld = false;
  let panState = null; // { startX, startY, scrollLeft, scrollTop }
  let drawState = null; // { mode, erase, start, last, points }
  let hoverPos = null; // { x, y } in image pixels
  let rafPending = false;

  // Exact 1D squared Euclidean distance transform (matches server mask-codec.ts).
  function edt1d(f, n, out, v, z) {
    let k = 0;
    v[0] = 0;
    z[0] = -EDT_INF;
    z[1] = EDT_INF;
    for (let q = 1; q < n; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = EDT_INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      const dx = q - v[k];
      out[q] = dx * dx + f[v[k]];
    }
  }

  function dilateCanvas(sourceCanvas, radius) {
    const r = Math.max(0, Math.round(radius));
    if (r === 0) return null;

    const srcCtx = sourceCanvas.getContext("2d");
    const src = srcCtx.getImageData(0, 0, imgW, imgH).data;
    const total = imgW * imgH;
    const bin = new Uint8Array(total);
    let any = false;
    for (let i = 0; i < total; i++) {
      if (src[i * 4 + 3] >= 128) {
        bin[i] = 1;
        any = true;
      }
    }

    const outCanvas = document.createElement("canvas");
    outCanvas.width = imgW;
    outCanvas.height = imgH;
    if (!any) return outCanvas;

    const maxDim = Math.max(imgW, imgH);
    const f = new Float64Array(maxDim);
    const d = new Float64Array(maxDim);
    const v = new Int32Array(maxDim);
    const z = new Float64Array(maxDim + 1);
    const pass1 = new Float64Array(total);

    for (let y = 0; y < imgH; y++) {
      const row = y * imgW;
      for (let x = 0; x < imgW; x++) {
        f[x] = bin[row + x] ? 0 : EDT_INF;
      }
      edt1d(f, imgW, d, v, z);
      for (let x = 0; x < imgW; x++) {
        pass1[row + x] = d[x];
      }
    }

    const outCtx = outCanvas.getContext("2d");
    const outImg = outCtx.createImageData(imgW, imgH);
    const outData = outImg.data;
    const rSq = r * r;
    for (let x = 0; x < imgW; x++) {
      for (let y = 0; y < imgH; y++) {
        f[y] = pass1[y * imgW + x];
      }
      edt1d(f, imgH, d, v, z);
      for (let y = 0; y < imgH; y++) {
        if (d[y] <= rSq) {
          const o = (y * imgW + x) * 4;
          outData[o] = 255;
          outData[o + 1] = 255;
          outData[o + 2] = 255;
          outData[o + 3] = 255;
        }
      }
    }
    outCtx.putImageData(outImg, 0, 0);
    return outCanvas;
  }

  function getActiveRegion() {
    return regions.find((r) => r.id === activeRegionId) ?? regions[0] ?? null;
  }

  function createRegion(initialPromptText = "") {
    const id = nextRegionId++;
    const color = REGION_COLORS[(id - 1) % REGION_COLORS.length];
    const canvas = document.createElement("canvas");
    canvas.width = imgW;
    canvas.height = imgH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const region = {
      id,
      color,
      canvas,
      ctx,
      dilatedCanvas: null,
      expandPx: 0,
      prompt: initialPromptText,
      undoStack: [],
      redoStack: [],
      maskedPixels: 0,
    };
    regions.push(region);
    activeRegionId = id;
    return region;
  }

  function refreshRegionMetrics(region) {
    if (region.expandPx > 0) {
      region.dilatedCanvas = dilateCanvas(region.canvas, region.expandPx);
    } else {
      region.dilatedCanvas = null;
    }
    const target = region.dilatedCanvas ?? region.canvas;
    const data = target.getContext("2d").getImageData(0, 0, imgW, imgH).data;
    let count = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] >= 128) count++;
    }
    region.maskedPixels = count;
    updateRegionCardStats(region);
  }

  function pushUndo(region) {
    const snap = region.ctx.getImageData(0, 0, imgW, imgH);
    region.undoStack.push(snap);
    if (region.undoStack.length > MAX_HISTORY) {
      region.undoStack.shift();
    }
    region.redoStack.length = 0;
    updateHistoryButtons();
  }

  function undoActive() {
    const region = getActiveRegion();
    if (!region || region.undoStack.length === 0) return;
    const current = region.ctx.getImageData(0, 0, imgW, imgH);
    region.redoStack.push(current);
    const prev = region.undoStack.pop();
    region.ctx.putImageData(prev, 0, 0);
    refreshRegionMetrics(region);
    updateHistoryButtons();
    scheduleRender();
  }

  function redoActive() {
    const region = getActiveRegion();
    if (!region || region.redoStack.length === 0) return;
    const current = region.ctx.getImageData(0, 0, imgW, imgH);
    region.undoStack.push(current);
    const next = region.redoStack.pop();
    region.ctx.putImageData(next, 0, 0);
    refreshRegionMetrics(region);
    updateHistoryButtons();
    scheduleRender();
  }

  function invertActive() {
    const region = getActiveRegion();
    if (!region) return;
    pushUndo(region);
    const imgData = region.ctx.getImageData(0, 0, imgW, imgH);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const wasMasked = d[i + 3] >= 128;
      if (wasMasked) {
        d[i] = 0;
        d[i + 1] = 0;
        d[i + 2] = 0;
        d[i + 3] = 0;
      } else {
        d[i] = 255;
        d[i + 1] = 255;
        d[i + 2] = 255;
        d[i + 3] = 255;
      }
    }
    region.ctx.putImageData(imgData, 0, 0);
    refreshRegionMetrics(region);
    clearError();
    scheduleRender();
  }

  function clearActive() {
    const region = getActiveRegion();
    if (!region || region.maskedPixels === 0) return;
    pushUndo(region);
    region.ctx.clearRect(0, 0, imgW, imgH);
    refreshRegionMetrics(region);
    clearError();
    scheduleRender();
  }

  function updateHistoryButtons() {
    const region = getActiveRegion();
    btnUndo.disabled = !region || region.undoStack.length === 0 || submitting || finished;
    btnRedo.disabled = !region || region.redoStack.length === 0 || submitting || finished;
  }

  function syncSlidersToActiveRegion() {
    const region = getActiveRegion();
    if (!region) return;
    edgeExpandInput.value = String(region.expandPx);
    edgeExpandVal.textContent = `${region.expandPx} px`;
    updateHistoryButtons();
  }

  function setTool(nextTool) {
    tool = nextTool;
    for (const btn of toolButtons) {
      const active = btn.dataset.tool === nextTool;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
    scheduleRender();
  }

  function setZoom(nextZoom) {
    zoom = Math.max(0.1, Math.min(8, nextZoom));
    stageCanvas.style.width = `${Math.max(1, Math.round(imgW * zoom))}px`;
    stageCanvas.style.height = `${Math.max(1, Math.round(imgH * zoom))}px`;
    stageCanvas.style.imageRendering = zoom >= 2 ? "pixelated" : "auto";
    zoomReadoutEl.textContent = `${Math.round(zoom * 100)}%`;
    scheduleRender();
  }

  function fitZoom() {
    const pad = 48;
    const availW = Math.max(160, stageInner.clientWidth - pad);
    const availH = Math.max(160, stageInner.clientHeight - pad);
    const ratio = Math.min(availW / imgW, availH / imgH);
    // Allow upscaling small images up to 4x so tiny assets are easy to mask.
    setZoom(Math.min(4, Math.max(0.1, ratio)));
  }

  function showError(msg) {
    formErrorEl.textContent = msg;
    formErrorEl.hidden = false;
  }

  function clearError() {
    formErrorEl.textContent = "";
    formErrorEl.hidden = true;
  }

  function updateOutputPreview() {
    if (!meta) return;
    if (regions.length === 1) {
      outputPreviewEl.textContent = `Saves: ${meta.outMaskName} + ${meta.outRequestName}`;
    } else {
      outputPreviewEl.textContent = `Saves: ${meta.outMaskName} (union), ${regions.length} region masks + ${meta.outRequestName}`;
    }
  }

  function updateRegionCardStats(region) {
    const card = regionsListEl.querySelector(`[data-region-id="${region.id}"]`);
    if (!card) return;
    const badge = card.querySelector(".region-coverage");
    if (!badge) return;
    if (region.maskedPixels > 0) {
      const pct = ((region.maskedPixels / (imgW * imgH)) * 100).toFixed(1);
      badge.textContent = `${pct}% masked`;
      badge.classList.add("has-mask");
    } else {
      badge.textContent = "Empty";
      badge.classList.remove("has-mask");
    }
  }

  function renderRegionsList() {
    regionsListEl.innerHTML = "";
    regions.forEach((region, index) => {
      const card = document.createElement("div");
      card.className = "region-card" + (region.id === activeRegionId ? " is-active" : "");
      card.dataset.regionId = String(region.id);

      const head = document.createElement("div");
      head.className = "region-head";
      head.addEventListener("click", (e) => {
        if (e.target.closest(".region-remove")) return;
        activeRegionId = region.id;
        renderRegionsList();
        syncSlidersToActiveRegion();
        scheduleRender();
      });

      const swatch = document.createElement("span");
      swatch.className = "region-swatch";
      swatch.style.background = region.color.hex;

      const name = document.createElement("span");
      name.className = "region-name";
      name.textContent = regions.length === 1 ? "Mask region" : `Region ${index + 1}`;

      const coverage = document.createElement("span");
      coverage.className = "region-coverage";

      head.append(swatch, name, coverage);

      if (regions.length > 1) {
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "region-remove";
        removeBtn.title = `Remove Region ${index + 1}`;
        removeBtn.setAttribute("aria-label", `Remove Region ${index + 1}`);
        removeBtn.textContent = "x";
        removeBtn.addEventListener("click", () => {
          const idx = regions.findIndex((r) => r.id === region.id);
          if (idx >= 0 && regions.length > 1) {
            regions.splice(idx, 1);
            if (activeRegionId === region.id) {
              activeRegionId = regions[Math.max(0, idx - 1)].id;
            }
            renderRegionsList();
            syncSlidersToActiveRegion();
            updateOutputPreview();
            scheduleRender();
          }
        });
        head.append(removeBtn);
      }

      const textarea = document.createElement("textarea");
      textarea.className = "region-prompt";
      textarea.dataset.regionPrompt = String(index + 1);
      textarea.setAttribute(
        "aria-label",
        regions.length === 1
          ? "What should change in the masked area?"
          : `Instructions for Region ${index + 1}`
      );
      textarea.placeholder =
        regions.length === 1
          ? "Describe what should change in the masked area..."
          : `What should change in Region ${index + 1}?`;
      textarea.value = region.prompt;
      textarea.addEventListener("focus", () => {
        if (activeRegionId !== region.id) {
          activeRegionId = region.id;
          for (const c of regionsListEl.querySelectorAll(".region-card")) {
            c.classList.toggle("is-active", Number(c.dataset.regionId) === activeRegionId);
          }
          syncSlidersToActiveRegion();
          scheduleRender();
        }
      });
      textarea.addEventListener("input", () => {
        region.prompt = textarea.value;
        clearError();
      });

      card.append(head, textarea);
      regionsListEl.append(card);
      updateRegionCardStats(region);
    });
    updateOutputPreview();
  }

  function clientToImagePoint(clientX, clientY) {
    const rect = stageCanvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * imgW;
    const y = ((clientY - rect.top) / rect.height) * imgH;
    return {
      x: Math.max(0, Math.min(imgW, x)),
      y: Math.max(0, Math.min(imgH, y)),
    };
  }

  function paintBrushSegment(ctx, from, to, size, erase) {
    ctx.save();
    ctx.globalCompositeOperation = erase ? "destination-out" : "source-over";
    ctx.strokeStyle = "#ffffff";
    ctx.fillStyle = "#ffffff";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = size;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    // Ensure a single click without movement paints a crisp circle.
    if (from.x === to.x && from.y === to.y) {
      ctx.beginPath();
      ctx.arc(to.x, to.y, size / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function commitBox(ctx, a, b, erase) {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    if (w < 1 || h < 1) return false;
    ctx.save();
    ctx.globalCompositeOperation = erase ? "destination-out" : "source-over";
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, y, w, h);
    ctx.restore();
    return true;
  }

  function commitLasso(ctx, points, erase) {
    if (points.length < 3) return false;
    ctx.save();
    ctx.globalCompositeOperation = erase ? "destination-out" : "source-over";
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].x, points[i].y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    return true;
  }

  function scheduleRender() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      renderStage();
    });
  }

  function renderStage() {
    if (!baseImg) return;
    stageCtx.clearRect(0, 0, imgW, imgH);
    stageCtx.drawImage(baseImg, 0, 0, imgW, imgH);

    if (showOverlay) {
      for (const region of regions) {
        const isActive = region.id === activeRegionId;
        // During an active brush drag on this region, draw the raw strokes live;
        // after pointerup, dilatedCanvas is refreshed for accurate preview.
        const useDilated =
          region.dilatedCanvas && !(drawState && isActive && drawState.mode === "brush");
        const src = useDilated ? region.dilatedCanvas : region.canvas;

        scratchCtx.clearRect(0, 0, imgW, imgH);
        scratchCtx.globalCompositeOperation = "source-over";
        scratchCtx.drawImage(src, 0, 0);
        scratchCtx.globalCompositeOperation = "source-in";
        scratchCtx.fillStyle = region.color.hex;
        scratchCtx.fillRect(0, 0, imgW, imgH);
        scratchCtx.globalCompositeOperation = "source-over";

        stageCtx.save();
        stageCtx.globalAlpha = isActive ? overlayOpacity : overlayOpacity * 0.55;
        stageCtx.drawImage(scratchCanvas, 0, 0);
        stageCtx.restore();
      }
    }

    const active = getActiveRegion();
    const invScale = 1 / Math.max(0.25, zoom);

    // Live box or lasso preview while dragging
    if (drawState && active) {
      if (drawState.mode === "box") {
        const x = Math.min(drawState.start.x, drawState.last.x);
        const y = Math.min(drawState.start.y, drawState.last.y);
        const w = Math.abs(drawState.last.x - drawState.start.x);
        const h = Math.abs(drawState.last.y - drawState.start.y);
        stageCtx.save();
        stageCtx.fillStyle = drawState.erase
          ? "rgba(255, 255, 255, 0.25)"
          : `rgba(${active.color.rgb.join(",")}, ${Math.min(0.7, overlayOpacity)})`;
        stageCtx.fillRect(x, y, w, h);
        stageCtx.strokeStyle = "#ffffff";
        stageCtx.lineWidth = 2 * invScale;
        stageCtx.setLineDash([6 * invScale, 4 * invScale]);
        stageCtx.strokeRect(x, y, w, h);
        stageCtx.restore();
      } else if (drawState.mode === "lasso" && drawState.points.length >= 2) {
        stageCtx.save();
        stageCtx.beginPath();
        stageCtx.moveTo(drawState.points[0].x, drawState.points[0].y);
        for (let i = 1; i < drawState.points.length; i++) {
          stageCtx.lineTo(drawState.points[i].x, drawState.points[i].y);
        }
        stageCtx.closePath();
        stageCtx.fillStyle = drawState.erase
          ? "rgba(255, 255, 255, 0.25)"
          : `rgba(${active.color.rgb.join(",")}, ${Math.min(0.7, overlayOpacity)})`;
        stageCtx.fill();
        stageCtx.strokeStyle = "#ffffff";
        stageCtx.lineWidth = 2 * invScale;
        stageCtx.setLineDash([6 * invScale, 4 * invScale]);
        stageCtx.stroke();
        stageCtx.restore();
      }
    }

    // Live brush / erase size ring cursor
    if (hoverPos && !panState && !isSpaceHeld && (tool === "brush" || tool === "erase")) {
      stageCtx.save();
      stageCtx.beginPath();
      stageCtx.arc(hoverPos.x, hoverPos.y, brushSize / 2, 0, Math.PI * 2);
      stageCtx.strokeStyle = "rgba(0, 0, 0, 0.75)";
      stageCtx.lineWidth = 3 * invScale;
      stageCtx.stroke();
      stageCtx.strokeStyle = tool === "erase" ? "#ffffff" : (active?.color.hex ?? "#ffffff");
      stageCtx.lineWidth = 1.5 * invScale;
      stageCtx.stroke();
      stageCtx.restore();
    }
  }

  function finishStroke() {
    if (!drawState) return;
    const region = getActiveRegion();
    const state = drawState;
    drawState = null;

    if (region) {
      let changed = true;
      if (state.mode === "box") {
        changed = commitBox(region.ctx, state.start, state.last, state.erase);
      } else if (state.mode === "lasso") {
        changed = commitLasso(region.ctx, state.points, state.erase);
      }
      if (!changed && region.undoStack.length > 0) {
        region.undoStack.pop();
        updateHistoryButtons();
      } else {
        refreshRegionMetrics(region);
        clearError();
      }
    }
    scheduleRender();
  }

  // Pointer handlers on canvas
  stageCanvas.addEventListener("pointerdown", (e) => {
    if (submitting || finished) return;
    if (e.button === 1 || (e.button === 0 && isSpaceHeld)) {
      e.preventDefault();
      panState = {
        startX: e.clientX,
        startY: e.clientY,
        scrollLeft: stageInner.scrollLeft,
        scrollTop: stageInner.scrollTop,
      };
      return;
    }
    if (e.button !== 0) return;

    const region = getActiveRegion();
    if (!region) return;

    e.preventDefault();
    try {
      stageCanvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without an active OS pointer id.
    }

    const pt = clientToImagePoint(e.clientX, e.clientY);
    hoverPos = pt;
    const erase = tool === "erase" || e.altKey;
    pushUndo(region);

    if (tool === "brush" || tool === "erase") {
      drawState = { mode: "brush", erase, start: pt, last: pt, points: [] };
      paintBrushSegment(region.ctx, pt, pt, brushSize, erase);
    } else if (tool === "box") {
      drawState = { mode: "box", erase, start: pt, last: pt, points: [] };
    } else if (tool === "lasso") {
      drawState = { mode: "lasso", erase, start: pt, last: pt, points: [pt] };
    }
    scheduleRender();
  });

  window.addEventListener("pointermove", (e) => {
    if (panState) {
      stageInner.scrollLeft = panState.scrollLeft - (e.clientX - panState.startX);
      stageInner.scrollTop = panState.scrollTop - (e.clientY - panState.startY);
      return;
    }

    if (drawState) {
      const pt = clientToImagePoint(e.clientX, e.clientY);
      hoverPos = pt;
      const region = getActiveRegion();
      if (drawState.mode === "brush" && region) {
        paintBrushSegment(region.ctx, drawState.last, pt, brushSize, drawState.erase);
        drawState.last = pt;
      } else if (drawState.mode === "box") {
        drawState.last = pt;
      } else if (drawState.mode === "lasso") {
        const prev = drawState.points[drawState.points.length - 1];
        const dx = pt.x - prev.x;
        const dy = pt.y - prev.y;
        if (dx * dx + dy * dy >= 4) {
          drawState.points.push(pt);
        }
        drawState.last = pt;
      }
      scheduleRender();
    }
  });

  stageCanvas.addEventListener("pointermove", (e) => {
    if (!drawState && !panState) {
      hoverPos = clientToImagePoint(e.clientX, e.clientY);
      scheduleRender();
    }
  });

  stageCanvas.addEventListener("pointerleave", () => {
    if (!drawState) {
      hoverPos = null;
      scheduleRender();
    }
  });

  window.addEventListener("pointerup", (e) => {
    if (panState) {
      panState = null;
      return;
    }
    if (drawState) {
      try {
        stageCanvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if capture was not set.
      }
      finishStroke();
    }
  });

  window.addEventListener("pointercancel", () => {
    panState = null;
    if (drawState) {
      const region = getActiveRegion();
      drawState = null;
      if (region && region.undoStack.length > 0) {
        const prev = region.undoStack.pop();
        region.ctx.putImageData(prev, 0, 0);
        refreshRegionMetrics(region);
        updateHistoryButtons();
      }
      scheduleRender();
    }
  });

  // Wheel zoom
  stageInner.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || e.metaKey || !e.shiftKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        setZoom(zoom * factor);
      }
    },
    { passive: false }
  );

  // Toolbar bindings
  for (const btn of toolButtons) {
    btn.addEventListener("click", () => setTool(btn.dataset.tool));
  }
  btnUndo.addEventListener("click", undoActive);
  btnRedo.addEventListener("click", redoActive);
  btnInvert.addEventListener("click", invertActive);
  btnClear.addEventListener("click", clearActive);

  btnToggleOverlay.addEventListener("click", () => {
    showOverlay = !showOverlay;
    btnToggleOverlay.classList.toggle("is-active", showOverlay);
    btnToggleOverlay.setAttribute("aria-pressed", showOverlay ? "true" : "false");
    scheduleRender();
  });

  btnZoomOut.addEventListener("click", () => setZoom(zoom / 1.25));
  btnZoomIn.addEventListener("click", () => setZoom(zoom * 1.25));
  btnZoomFit.addEventListener("click", fitZoom);
  btnZoom100.addEventListener("click", () => setZoom(1));

  brushSizeInput.addEventListener("input", () => {
    brushSize = parseInt(brushSizeInput.value, 10) || 20;
    brushSizeVal.textContent = `${brushSize} px`;
    scheduleRender();
  });

  edgeExpandInput.addEventListener("input", () => {
    const region = getActiveRegion();
    if (!region) return;
    region.expandPx = parseInt(edgeExpandInput.value, 10) || 0;
    edgeExpandVal.textContent = `${region.expandPx} px`;
    refreshRegionMetrics(region);
    scheduleRender();
  });

  overlayOpacityInput.addEventListener("input", () => {
    const pct = parseInt(overlayOpacityInput.value, 10) || 48;
    overlayOpacity = pct / 100;
    overlayOpacityVal.textContent = `${pct}%`;
    scheduleRender();
  });

  btnAddRegion.addEventListener("click", () => {
    if (submitting || finished) return;
    const region = createRegion("");
    renderRegionsList();
    syncSlidersToActiveRegion();
    scheduleRender();
    const card = regionsListEl.querySelector(`[data-region-id="${region.id}"] textarea`);
    if (card) card.focus();
  });

  function setBusy(busy) {
    submitting = busy;
    btnSubmit.disabled = busy || finished;
    btnCancel.disabled = busy || finished;
    btnAddRegion.disabled = busy || finished;
    btnSubmit.textContent = busy ? "Saving..." : "Submit Mask & Prompt";
    updateHistoryButtons();
  }

  function showCompletion(cancelled, title, details) {
    finished = true;
    setBusy(false);
    doneBadge.textContent = cancelled ? "Cancelled" : "Saved";
    doneBadge.classList.toggle("is-cancelled", cancelled);
    doneTitle.textContent = title;
    doneSubtitle.textContent = "You can close this browser tab and return to your terminal.";
    doneDetails.textContent = details;
    doneDetails.hidden = !details;
    doneBanner.hidden = false;
  }

  async function handleSubmit() {
    if (submitting || finished) return;
    clearError();

    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      const label = regions.length === 1 ? "Mask" : `Region ${i + 1}`;
      if (r.maskedPixels === 0) {
        activeRegionId = r.id;
        renderRegionsList();
        syncSlidersToActiveRegion();
        scheduleRender();
        showError(`${label} has no painted pixels. Paint a region on the image first.`);
        return;
      }
      if (!r.prompt.trim()) {
        activeRegionId = r.id;
        renderRegionsList();
        syncSlidersToActiveRegion();
        scheduleRender();
        showError(`${label} needs edit instructions. Type what should change there.`);
        const ta = regionsListEl.querySelector(`[data-region-id="${r.id}"] textarea`);
        if (ta) ta.focus();
        return;
      }
    }

    setBusy(true);
    try {
      const payload = {
        regions: regions.map((r) => ({
          prompt: r.prompt.trim(),
          expandPx: r.expandPx,
          maskPngBase64: r.canvas.toDataURL("image/png"),
        })),
      };

      const res = await fetch("/api/submit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Mask-UI-Token": token,
        },
        body: JSON.stringify(payload),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBusy(false);
        showError(data.error || `Submit failed (HTTP ${res.status}).`);
        return;
      }

      const lines = [`Request: ${data.request}`, `Mask:    ${data.mask}`, `Image:   ${data.image}`];
      if (Array.isArray(data.regions)) {
        data.regions.forEach((r, idx) => {
          lines.push(`Region ${idx + 1}: ${r.mask}`);
          lines.push(`  Prompt: ${r.prompt}`);
        });
      } else {
        lines.push(`Prompt:  ${data.prompt}`);
      }
      showCompletion(false, "Mask and edit request saved", lines.join("\n"));
    } catch (err) {
      setBusy(false);
      showError(`Could not save mask: ${err.message}`);
    }
  }

  async function handleCancel() {
    if (submitting || finished) return;
    setBusy(true);
    try {
      await fetch("/api/cancel", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Mask-UI-Token": token,
        },
        body: "{}",
      });
    } catch {
      // Server may already be closing.
    }
    showCompletion(true, "Mask editing cancelled", "No mask or request files were written.");
  }

  btnSubmit.addEventListener("click", handleSubmit);
  btnCancel.addEventListener("click", handleCancel);

  // Keyboard shortcuts
  function isTypingTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === "TEXTAREA" || tag === "INPUT" || el.isContentEditable;
  }

  window.addEventListener("keydown", (e) => {
    if (finished) return;

    // Ctrl+Enter / Cmd+Enter submits from anywhere (including textareas).
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      handleSubmit();
      return;
    }

    if (e.key === "Escape" && drawState) {
      e.preventDefault();
      // Abort in-progress box/lasso/brush and restore the pre-stroke undo state.
      const region = getActiveRegion();
      drawState = null;
      if (region && region.undoStack.length > 0) {
        const prev = region.undoStack.pop();
        region.ctx.putImageData(prev, 0, 0);
        refreshRegionMetrics(region);
        updateHistoryButtons();
      }
      scheduleRender();
      return;
    }

    if (isTypingTarget(e.target)) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) redoActive();
      else undoActive();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      redoActive();
      return;
    }

    if (e.code === "Space") {
      e.preventDefault();
      isSpaceHeld = true;
      stageInner.classList.add("is-panning");
      return;
    }

    const key = e.key.toLowerCase();
    if (key === "b") setTool("brush");
    else if (key === "e") setTool("erase");
    else if (key === "r") setTool("box");
    else if (key === "l") setTool("lasso");
    else if (key === "i") invertActive();
    else if (key === "v") btnToggleOverlay.click();
    else if (key === "0") fitZoom();
    else if (key === "1") setZoom(1);
    else if (key === "+" || key === "=") setZoom(zoom * 1.25);
    else if (key === "-") setZoom(zoom / 1.25);
    else if (key === "[") {
      brushSize = Math.max(2, brushSize - Math.max(2, Math.round(brushSize * 0.15)));
      brushSizeInput.value = String(brushSize);
      brushSizeVal.textContent = `${brushSize} px`;
      scheduleRender();
    } else if (key === "]") {
      const maxBrush = parseInt(brushSizeInput.max, 10) || 250;
      brushSize = Math.min(maxBrush, brushSize + Math.max(2, Math.round(brushSize * 0.15)));
      brushSizeInput.value = String(brushSize);
      brushSizeVal.textContent = `${brushSize} px`;
      scheduleRender();
    }
  });

  window.addEventListener("keyup", (e) => {
    if (e.code === "Space") {
      isSpaceHeld = false;
      stageInner.classList.remove("is-panning");
    }
  });

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Failed to load ${src}`));
      img.src = src;
    });
  }

  async function init() {
    try {
      const res = await fetch("/api/meta");
      if (!res.ok) throw new Error(`Failed to load metadata (HTTP ${res.status})`);
      meta = await res.json();

      imgW = meta.width;
      imgH = meta.height;
      stageCanvas.width = imgW;
      stageCanvas.height = imgH;
      scratchCanvas.width = imgW;
      scratchCanvas.height = imgH;

      imageTitleEl.textContent = meta.imageName;
      imageTitleEl.title = meta.imagePath;
      document.title = `art mask-ui: ${meta.imageName}`;
      imageDimsEl.textContent = `${imgW} x ${imgH}`;

      const warnings = [];
      if (meta.exceeds2k) warnings.push(">2K base");
      if (meta.hasAlpha) warnings.push("has alpha");
      if (warnings.length > 0) {
        imageWarnEl.textContent = `Note: ${warnings.join(", ")}`;
        imageWarnEl.title = "Nano Banana 3 mask edits prefer opaque base images at 2K or smaller.";
        imageWarnEl.hidden = false;
      }

      // Scale brush bounds sensibly to the image dimensions.
      const maxBrush = Math.max(250, Math.round(Math.max(imgW, imgH) * 0.25));
      brushSizeInput.max = String(maxBrush);
      const defaultBrush = Math.max(8, Math.min(80, Math.round(Math.min(imgW, imgH) * 0.04)));
      brushSize = defaultBrush;
      brushSizeInput.value = String(defaultBrush);
      brushSizeVal.textContent = `${defaultBrush} px`;

      baseImg = await loadImage("/api/image");
      const firstRegion = createRegion(meta.initialPrompt || "");

      if (meta.hasInitialMask) {
        const maskImg = await loadImage("/api/initial-mask");
        firstRegion.ctx.drawImage(maskImg, 0, 0, imgW, imgH);
        refreshRegionMetrics(firstRegion);
        initialMaskBanner.textContent = `Pre-loaded mask from ${meta.initialMaskName}. Paint or erase to adjust before submitting.`;
        initialMaskBanner.hidden = false;
      }

      renderRegionsList();
      syncSlidersToActiveRegion();
      fitZoom();
      scheduleRender();
    } catch (err) {
      showError(`Failed to initialize mask editor: ${err.message}`);
    }
  }

  init();
})();
