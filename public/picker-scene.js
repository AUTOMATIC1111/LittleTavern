const SVG_VIEW_WIDTH = 420;
const X_MIN = -24;
const X_SPAN = 468;
const SYNODIC_MS = 29.53058867 * 86400000;
const NEW_MOON_EPOCH = Date.UTC(2024, 0, 11, 11, 57, 0);

const PALETTE = {
  skyTop: {
    twilight: [42, 46, 86],
    day: [59, 158, 255]
  },
  skyMid: {
    twilight: [158, 86, 114],
    day: [126, 196, 255]
  },
  skyHorizon: {
    twilight: [244, 152, 112],
    day: [168, 223, 255]
  },
  mtn1: {
    night: [20, 24, 34],
    twilight: [54, 48, 72],
    day: [122, 166, 206]
  },
  mtn2: {
    night: [24, 30, 43],
    twilight: [46, 44, 68],
    day: [96, 140, 184]
  },
  mtn3: {
    night: [29, 36, 51],
    twilight: [42, 42, 64],
    day: [74, 114, 156]
  },
  trees: {
    'back-light': {
      night: [30, 46, 41],
      twilight: [44, 56, 54],
      day: [66, 118, 84]
    },
    'back-mid': {
      night: [25, 40, 35],
      twilight: [38, 49, 48],
      day: [54, 102, 72]
    },
    'front-mid': {
      night: [25, 40, 35],
      twilight: [36, 47, 46],
      day: [48, 94, 66]
    },
    'front-dark': {
      night: [20, 33, 29],
      twilight: [29, 39, 39],
      day: [36, 76, 52]
    }
  },
  hill0: {
    night: [31, 45, 39],
    twilight: [44, 52, 48],
    day: [72, 126, 78]
  },
  hill1: {
    night: [28, 39, 36],
    twilight: [36, 42, 42],
    day: [52, 86, 62]
  },
  hill2: {
    night: [25, 31, 34],
    twilight: [27, 31, 36],
    day: [34, 46, 44]
  },
  pathOuter: {
    night: [39, 44, 54],
    day: [68, 74, 84]
  },
  pathInner: {
    night: [48, 54, 66],
    day: [88, 94, 104]
  },
  houseFront: {
    night: [112, 64, 34],
    day: [140, 81, 44]
  },
  houseSide: {
    night: [71, 38, 20],
    day: [84, 45, 26]
  },
  roofRight: {
    night: [162, 66, 54],
    day: [186, 78, 64]
  },
  roofLeft: {
    night: [179, 76, 63],
    day: [191, 83, 69]
  }
};

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function smoothstep(edge0, edge1, value) {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerp(start, end, t) {
  return start + (end - start) * t;
}

function lerpRGB(first, second, t) {
  const k = clamp(t, 0, 1);
  return [
    Math.round(lerp(first[0], second[0], k)),
    Math.round(lerp(first[1], second[1], k)),
    Math.round(lerp(first[2], second[2], k))
  ];
}

function shiftRGB(color, dr, dg, db) {
  return [
    clamp(Math.round(color[0] + dr), 0, 255),
    clamp(Math.round(color[1] + dg), 0, 255),
    clamp(Math.round(color[2] + db), 0, 255)
  ];
}

function rgbString(color) {
  return `rgb(${color[0]}, ${color[1]}, ${color[2]})`;
}

function blendThree(palette, twilightAmount, dayAmount) {
  const base = lerpRGB(palette.night, palette.day, dayAmount);
  return lerpRGB(base, palette.twilight, twilightAmount * 0.72);
}

export function arcYFromX(x) {
  const u = (x - 210) / 210;
  return 26 + 98 * Math.pow(Math.abs(u), 4.66);
}

export function moonPhaseShape(dateObj) {
  const ageMs = (((dateObj.getTime() - NEW_MOON_EPOCH) % SYNODIC_MS) + SYNODIC_MS) % SYNODIC_MS;
  const cycle = ageMs / SYNODIC_MS;
  const rawIllum = (1 - Math.cos(cycle * 2 * Math.PI)) / 2;
  let effectiveCycle = cycle;
  if (rawIllum < 0.08) effectiveCycle = cycle < 0.5 ? 0.092 : 0.908;
  const radius = 12;
  const cosPhi = Math.cos(effectiveCycle * 2 * Math.PI);
  const rx = Math.pow(Math.abs(cosPhi), 0.78) * radius;
  let d;
  let tiltDeg = 0;
  if (rawIllum >= 0.985) {
    d = `M 0 ${-radius} A ${radius} ${radius} 0 1 0 0 ${radius} A ${radius} ${radius} 0 1 0 0 ${-radius} Z`;
  } else if (effectiveCycle < 0.5) {
    const termSweep = cosPhi > 0 ? 0 : 1;
    d = `M 0 ${-radius} A ${radius} ${radius} 0 0 1 0 ${radius} A ${rx.toFixed(2)} ${radius} 0 0 ${termSweep} 0 ${-radius} Z`;
    tiltDeg = 32;
  } else {
    const termSweep = cosPhi > 0 ? 1 : 0;
    d = `M 0 ${-radius} A ${radius} ${radius} 0 0 0 0 ${radius} A ${rx.toFixed(2)} ${radius} 0 0 ${termSweep} 0 ${-radius} Z`;
    tiltDeg = -32;
  }
  return {
    d,
    tiltDeg,
    haloOpacity: 0.34 + 0.66 * rawIllum
  };
}

export function getRealTimePhase(dateObj) {
  const localHours =
    dateObj.getHours() +
    dateObj.getMinutes() / 60 +
    dateObj.getSeconds() / 3600 +
    dateObj.getMilliseconds() / 3600000;
  return ((((localHours - 18) / 12) % 2) + 2) % 2;
}

function normalizePhase(value) {
  return ((value % 2) + 2) % 2;
}

export function createTavernScene(svgEl) {
  const pick = selector => svgEl.querySelector(selector);
  const pickAll = selector => Array.from(svgEl.querySelectorAll(selector));

  const moonGroup = pick('#moon-group');
  const moonHaloGroup = pick('#moon-halo-group');
  const moonLitPath = pick('#moon-lit');
  const sunGroup = pick('#sun-group');
  const celestialHitHandle = pick('#celestial-hit-handle');

  const skyBackdrop = pick('#sky-backdrop');
  const skyStop0 = pick('#sky-stop-0');
  const skyStop1 = pick('#sky-stop-1');
  const skyStop2 = pick('#sky-stop-2');

  const dayClouds = pick('#day-clouds');
  const starsGroup = pick('#stars-group');
  const firefliesGroup = pick('#fireflies-group');

  const mtnFadeLeft = pick('#mtn-fade-left');
  const mtnFadeRight = pick('#mtn-fade-right');
  const mtn1 = pick('#mtn-1');
  const mtn2 = pick('#mtn-2');
  const mtn3 = pick('#mtn-3');

  const treePolys = pickAll('.tavern-tree-poly');

  const houseShadow = pick('#house-shadow');
  const treeShadows = pickAll('.tavern-tree-shadow');
  const treeShadowGradStops = new Map(
    treeShadows.map(shadow => [
      shadow.dataset.grad,
      pickAll(`#${shadow.dataset.grad} stop`)
    ])
  );

  const hillStop0 = pick('#hill-stop-0');
  const hillStop1 = pick('#hill-stop-1');
  const hillStop2 = pick('#hill-stop-2');
  const pathOuter = pick('#path-outer');
  const pathInner = pick('#path-inner');

  const houseFrontStops = [pick('#front-wall-stop-0'), pick('#front-wall-stop-1')];
  const houseSideWall = pick('#house-side-wall');
  const houseRoofSlopeStops = [pick('#roof-slope-stop-0'), pick('#roof-slope-stop-1')];
  const houseRoofFasciaStops = [pick('#roof-fascia-stop-0'), pick('#roof-fascia-stop-1')];
  const roofShadowFront = pick('#roof-shadow-front');
  const roofShadowSide = pick('#roof-shadow-side');

  const backSpill = pick('#back-spill');
  const backRimSpill = pick('#back-rim-spill');
  const frontSpill = pick('#front-spill');
  const doorWallGlow = pick('#door-wall-glow');

  let manualPhaseOffset = 0;
  let phase = getRealTimePhase(new Date());

  const applyCurrentMoonPhase = dateObj => {
    const shape = moonPhaseShape(dateObj);
    moonLitPath.setAttribute('d', shape.d);
    moonLitPath.setAttribute('transform', shape.tiltDeg ? `rotate(${shape.tiltDeg})` : '');
    moonHaloGroup.setAttribute('opacity', shape.haloOpacity.toFixed(3));
  };

  const updateScene = () => {
    const p = normalizePhase(phase);
    const isDay = p >= 1;
    const localT = isDay ? p - 1 : p;

    const activeX = X_MIN + localT * X_SPAN;
    const activeY = arcYFromX(activeX);

    celestialHitHandle.setAttribute('transform', `translate(${activeX.toFixed(2)}, ${activeY.toFixed(2)})`);

    if (!isDay) {
      const moonHorizonFade = 1 - smoothstep(112, 144, activeY);
      moonGroup.setAttribute('transform', `translate(${activeX.toFixed(2)}, ${activeY.toFixed(2)})`);
      moonGroup.setAttribute('opacity', moonHorizonFade.toFixed(3));
      sunGroup.setAttribute('transform', 'translate(-40, 190)');
      sunGroup.setAttribute('opacity', '0');
    } else {
      sunGroup.setAttribute('transform', `translate(${activeX.toFixed(2)}, ${activeY.toFixed(2)})`);
      sunGroup.setAttribute('opacity', '1');
      moonGroup.setAttribute('transform', 'translate(-40, 190)');
      moonGroup.setAttribute('opacity', '0');
    }

    const sunAlt = -Math.sin(p * Math.PI);
    const dayFactor = smoothstep(-0.18, 0.44, sunAlt);
    const twilightFactor = Math.exp(-Math.pow((sunAlt - 0.02) / 0.25, 2));
    const horizonWeight = Math.sin(localT * Math.PI);
    const elevation = clamp(1 - Math.abs((activeX - 210) / 210), 0, 1);
    const sunDir = clamp((activeX - 210) / 210, -1, 1);
    const lowSun = 1 - horizonWeight;

    const skyOpacity = clamp(dayFactor * 1.15 + twilightFactor * 0.78, 0, 1);
    skyBackdrop.setAttribute('opacity', skyOpacity.toFixed(3));

    const skyBlend = smoothstep(0.14, 0.78, dayFactor);
    skyStop0.setAttribute('stop-color', rgbString(lerpRGB(PALETTE.skyTop.twilight, PALETTE.skyTop.day, skyBlend)));
    skyStop1.setAttribute('stop-color', rgbString(lerpRGB(PALETTE.skyMid.twilight, PALETTE.skyMid.day, skyBlend)));
    skyStop2.setAttribute('stop-color', rgbString(lerpRGB(PALETTE.skyHorizon.twilight, PALETTE.skyHorizon.day, skyBlend)));

    const cloudOpacity = smoothstep(0.32, 0.85, dayFactor);
    dayClouds.setAttribute('opacity', cloudOpacity.toFixed(3));

    const nightElementsOpacity = 1 - smoothstep(0.05, 0.55, skyOpacity);
    starsGroup.setAttribute('opacity', nightElementsOpacity.toFixed(3));
    firefliesGroup.setAttribute('opacity', nightElementsOpacity.toFixed(3));

    const edgeOpacity = smoothstep(0.05, 0.55, skyOpacity);
    mtnFadeLeft.setAttribute('stop-opacity', edgeOpacity.toFixed(3));
    mtnFadeRight.setAttribute('stop-opacity', edgeOpacity.toFixed(3));

    const mtnElevBoost = horizonWeight * lerp(4, 12, dayFactor);
    mtn1.setAttribute('fill', rgbString(shiftRGB(blendThree(PALETTE.mtn1, twilightFactor, dayFactor), mtnElevBoost, mtnElevBoost, mtnElevBoost * 1.1)));
    mtn2.setAttribute('fill', rgbString(shiftRGB(blendThree(PALETTE.mtn2, twilightFactor, dayFactor), mtnElevBoost * 0.9, mtnElevBoost * 0.9, mtnElevBoost)));
    mtn3.setAttribute('fill', rgbString(shiftRGB(blendThree(PALETTE.mtn3, twilightFactor, dayFactor), mtnElevBoost * 0.8, mtnElevBoost * 0.8, mtnElevBoost * 0.9)));

    const treeDirStrength = horizonWeight * lerp(9, 22, dayFactor);
    const treeWarmStrength = horizonWeight * lerp(2, 6, dayFactor);
    const treeElevShift = horizonWeight * lerp(3, 8, dayFactor);
    const treeColorsByX = {};

    treePolys.forEach(poly => {
      const layer = poly.dataset.layer;
      const treeX = parseFloat(poly.dataset.x);
      const baseCol = blendThree(PALETTE.trees[layer], twilightFactor, dayFactor);
      const dist = Math.abs(treeX - activeX);
      const proximity = clamp(1 - dist / 340, 0, 1);
      const dirBias = (proximity - 0.5) * treeDirStrength;
      const warmShift = proximity * treeWarmStrength;
      const finalCol = shiftRGB(
        baseCol,
        dirBias + warmShift + treeElevShift,
        dirBias + treeElevShift,
        dirBias - warmShift * 0.6 + treeElevShift
      );
      treeColorsByX[treeX] = finalCol;
      poly.setAttribute('fill', rgbString(finalCol));
    });

    hillStop0.setAttribute('stop-color', rgbString(blendThree(PALETTE.hill0, twilightFactor, dayFactor)));
    hillStop1.setAttribute('stop-color', rgbString(blendThree(PALETTE.hill1, twilightFactor, dayFactor)));
    hillStop2.setAttribute('stop-color', rgbString(blendThree(PALETTE.hill2, twilightFactor, dayFactor)));
    pathOuter.setAttribute('fill', rgbString(lerpRGB(PALETTE.pathOuter.night, PALETTE.pathOuter.day, dayFactor)));
    pathInner.setAttribute('fill', rgbString(lerpRGB(PALETTE.pathInner.night, PALETTE.pathInner.day, dayFactor)));

    const houseShadowOpacity = smoothstep(0.18, 0.72, sunAlt) * (isDay ? horizonWeight : 0);
    houseShadow.setAttribute('opacity', houseShadowOpacity.toFixed(3));
    if (houseShadowOpacity > 0.005) {
      const houseDx = -sunDir * 34;
      const houseDy = 9 + (1 - elevation) * 7;
      houseShadow.setAttribute(
        'points',
        `182,146 247,146 ${(247 + houseDx).toFixed(1)},${(146 + houseDy).toFixed(1)} ${(182 + houseDx).toFixed(1)},${(146 + houseDy).toFixed(1)}`
      );
    }

    const treeShadowPresence = isDay ? smoothstep(0.04, 0.28, sunAlt) : 0;
    const treeShadowOpacity = treeShadowPresence * lerp(0.04, 0.92, lowSun);
    const treeShadowStretch = lerp(0.35, 2.3, lowSun);
    const treeShadowDrop = lerp(2.5, 16, lowSun);
    treeShadows.forEach(shadow => {
      shadow.setAttribute('opacity', treeShadowOpacity.toFixed(3));
      if (treeShadowOpacity <= 0) return;
      const baseX = parseFloat(shadow.dataset.bx);
      const baseY = parseFloat(shadow.dataset.by);
      const width = parseFloat(shadow.dataset.w);
      const height = parseFloat(shadow.dataset.h);
      const tipX = baseX - sunDir * height * 1.15 * treeShadowStretch;
      const tipY = baseY + treeShadowDrop;
      shadow.setAttribute(
        'points',
        `${(baseX - width).toFixed(1)},${baseY.toFixed(1)} ${(baseX + width).toFixed(1)},${baseY.toFixed(1)} ${tipX.toFixed(1)},${tipY.toFixed(1)}`
      );

      const treeCol = treeColorsByX[baseX];
      if (treeCol) {
        const shadowColStr = rgbString(shiftRGB(treeCol, -14 * lowSun, -16 * lowSun, -12 * lowSun));
        const stops = treeShadowGradStops.get(shadow.dataset.grad);
        if (stops) stops.forEach(stop => stop.setAttribute('stop-color', shadowColStr));
      }
    });

    const roofShadowLevel = lerp(0.04, 1, dayFactor);
    const roofShadowDepth = lerp(0.55, 1.15, lowSun);
    const sunProgress = clamp((sunDir + 1) / 2, 0, 1);
    const sunFromLeft = Math.max(0, -sunDir);
    const roofShadowShift = isDay ? -sunDir * 16 * dayFactor : 0;
    roofShadowFront.setAttribute('transform', `translate(${roofShadowShift.toFixed(1)} 0)`);
    roofShadowFront.setAttribute('opacity', (0.52 * roofShadowLevel).toFixed(3));
    roofShadowSide.setAttribute('x', (144 + Math.max(0, sunDir) * 12 * dayFactor).toFixed(1));
    roofShadowSide.setAttribute('height', (18 + 10 * roofShadowDepth + sunFromLeft * 12 * dayFactor).toFixed(1));
    roofShadowSide.setAttribute('opacity', (roofShadowLevel * lerp(1, 0.55, sunProgress)).toFixed(3));

    const lightDir = sunDir * horizonWeight;
    const sideStrength = lerp(5, 14, dayFactor);

    const frontCol = shiftRGB(lerpRGB(PALETTE.houseFront.night, PALETTE.houseFront.day, dayFactor), -lightDir * sideStrength * 0.4, -lightDir * sideStrength * 0.3, 0);
    const sideCol = shiftRGB(lerpRGB(PALETTE.houseSide.night, PALETTE.houseSide.day, dayFactor), lightDir * sideStrength, lightDir * sideStrength * 0.7, lightDir * sideStrength * 0.4);
    const roofRCol = shiftRGB(lerpRGB(PALETTE.roofRight.night, PALETTE.roofRight.day, dayFactor), lightDir * sideStrength, lightDir * sideStrength * 0.5, lightDir * sideStrength * 0.3);
    const roofLCol = shiftRGB(lerpRGB(PALETTE.roofLeft.night, PALETTE.roofLeft.day, dayFactor), -lightDir * sideStrength, -lightDir * sideStrength * 0.5, -lightDir * sideStrength * 0.3);

    const setHouseGradient = (stops, topColor, delta) => {
      stops[0].setAttribute('stop-color', rgbString(topColor));
      stops[1].setAttribute('stop-color', rgbString(shiftRGB(topColor, delta[0], delta[1], delta[2])));
    };
    setHouseGradient(houseFrontStops, frontCol, [-17, -14, -10]);
    houseSideWall.setAttribute('fill', rgbString(sideCol));
    setHouseGradient(houseRoofSlopeStops, roofRCol, [-18, -12, -11]);
    setHouseGradient(houseRoofFasciaStops, roofLCol, [-22, -17, -16]);

    const spillOpacity = lerp(1, 0.28, dayFactor);
    backSpill.setAttribute('opacity', spillOpacity.toFixed(3));
    backRimSpill.setAttribute('opacity', (spillOpacity * 0.85).toFixed(3));
    frontSpill.setAttribute('opacity', spillOpacity.toFixed(3));
    doorWallGlow.setAttribute('opacity', lerp(1, 0.35, dayFactor).toFixed(3));
  };

  let activePointerId = null;
  let lastClientX = 0;

  const moveDrag = clientX => {
    const rect = svgEl.getBoundingClientRect();
    if (!rect.width) return;
    const dxSvg = ((clientX - lastClientX) / rect.width) * SVG_VIEW_WIDTH;
    lastClientX = clientX;
    manualPhaseOffset = normalizePhase(manualPhaseOffset + dxSvg / X_SPAN);
    phase = normalizePhase(getRealTimePhase(new Date()) + manualPhaseOffset);
    updateScene();
  };

  const endDrag = () => {
    if (activePointerId === null) return;
    const pointerId = activePointerId;
    activePointerId = null;
    try {
      celestialHitHandle.releasePointerCapture(pointerId);
    } catch {}
    document.body.classList.remove('tavern-dragging');
  };

  const onPointerStart = event => {
    if (activePointerId !== null || !event.isPrimary) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    activePointerId = event.pointerId;
    lastClientX = event.clientX;
    document.body.classList.add('tavern-dragging');
    try {
      celestialHitHandle.setPointerCapture(event.pointerId);
    } catch {}
  };

  const onPointerMove = event => {
    if (event.pointerId !== activePointerId) return;
    moveDrag(event.clientX);
  };

  const onPointerEnd = event => {
    if (event.pointerId !== activePointerId) return;
    endDrag();
  };

  const onWindowBlur = () => {
    endDrag();
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') endDrag();
  };

  celestialHitHandle.addEventListener('pointerdown', onPointerStart);
  celestialHitHandle.addEventListener('lostpointercapture', onPointerEnd);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerEnd);
  window.addEventListener('pointercancel', onPointerEnd);
  window.addEventListener('blur', onWindowBlur);
  document.addEventListener('visibilitychange', onVisibilityChange);

  let lastMoonPhaseHour = -1;

  const syncSceneToTime = () => {
    const current = new Date();
    phase = normalizePhase(getRealTimePhase(current) + manualPhaseOffset);
    const hour = Math.floor(current.getTime() / 3600000);
    if (hour !== lastMoonPhaseHour) {
      lastMoonPhaseHour = hour;
      applyCurrentMoonPhase(current);
    }
    updateScene();
  };

  const timer = setInterval(() => {
    if (activePointerId !== null) return;
    syncSceneToTime();
  }, 30000);

  syncSceneToTime();

  return () => {
    clearInterval(timer);
    celestialHitHandle.removeEventListener('pointerdown', onPointerStart);
    celestialHitHandle.removeEventListener('lostpointercapture', onPointerEnd);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerEnd);
    window.removeEventListener('pointercancel', onPointerEnd);
    window.removeEventListener('blur', onWindowBlur);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    endDrag();
  };
}
