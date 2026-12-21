const SVG_VIEW_WIDTH = 420;
const SVG_VIEW_HEIGHT = 220;
const X_MIN = -24;
const X_SPAN = 468;
const ZENITH_Y = 26;
const HORIZON_Y = 124;
const LATITUDE = 45 * Math.PI / 180;
const AXIAL_TILT = 23.44 * Math.PI / 180;
const MS_PER_HOUR = 3600000;
const SYNODIC_MS = 29.53058867 * 86400000;
const NEW_MOON_EPOCH = Date.UTC(2024, 0, 11, 11, 57, 0);
const MAX_SIN_ALT = Math.sin(Math.PI / 2 - LATITUDE + AXIAL_TILT);
const SUN_HOUR_ANGLE_RATE = Math.PI / 12;
const MOON_HOUR_ANGLE_RATE = Math.PI / 12 - (2 * Math.PI * MS_PER_HOUR) / SYNODIC_MS;
const MOUSE_HIT_RADIUS = 34;
const TOUCH_HIT_RADIUS = 46;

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

export function screenYFromSinAlt(sinAlt) {
  const fraction = clamp(sinAlt / MAX_SIN_ALT, 0, 1);
  return HORIZON_Y - (HORIZON_Y - ZENITH_Y) * Math.sqrt(fraction);
}

function dayOfYear(dateObj) {
  const yearStart = Date.UTC(dateObj.getFullYear(), 0, 1);
  const dayStart = Date.UTC(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
  return Math.floor((dayStart - yearStart) / 86400000) + 1;
}

function solarEclipticLongitude(dateObj) {
  return 2 * Math.PI * (dayOfYear(dateObj) - 80) / 365.24;
}

function declinationFromLongitude(longitude) {
  return Math.asin(Math.sin(AXIAL_TILT) * Math.sin(longitude));
}

function hourAngleAtHorizon(declination) {
  const cosHourAngle = clamp(-Math.tan(LATITUDE) * Math.tan(declination), -1, 1);
  return Math.acos(cosHourAngle);
}

function normalizeAngle(angle) {
  const turn = 2 * Math.PI;
  return ((angle + Math.PI) % turn + turn) % turn - Math.PI;
}

function localHours(dateObj) {
  return dateObj.getHours() +
    dateObj.getMinutes() / 60 +
    dateObj.getSeconds() / 3600 +
    dateObj.getMilliseconds() / MS_PER_HOUR;
}

function wrapHours(hours) {
  return ((hours % 24) + 24) % 24;
}

function bodyState(declination, hourAngle, halfArc) {
  const sinAlt = Math.sin(LATITUDE) * Math.sin(declination) +
    Math.cos(LATITUDE) * Math.cos(declination) * Math.cos(hourAngle);
  const aboveHorizon = sinAlt > 0;
  const progress = aboveHorizon ? clamp((hourAngle + halfArc) / (2 * halfArc), 0, 1) : 0;
  return {
    declination,
    hourAngle,
    halfArc,
    sinAlt,
    aboveHorizon,
    progress,
    x: X_MIN + progress * X_SPAN,
    y: screenYFromSinAlt(sinAlt)
  };
}

export function sunState(dateObj) {
  const declination = declinationFromLongitude(solarEclipticLongitude(dateObj));
  const halfArc = hourAngleAtHorizon(declination);
  const hourAngle = normalizeAngle((localHours(dateObj) - 12) * Math.PI / 12);
  return {
    ...bodyState(declination, hourAngle, halfArc),
    noonSinAlt: Math.cos(LATITUDE - declination),
    dayLengthHours: halfArc * 24 / Math.PI
  };
}

export function moonCycle(dateObj) {
  const ageMs = (((dateObj.getTime() - NEW_MOON_EPOCH) % SYNODIC_MS) + SYNODIC_MS) % SYNODIC_MS;
  return ageMs / SYNODIC_MS;
}

export function moonState(dateObj) {
  const cycle = moonCycle(dateObj);
  const solarLongitude = solarEclipticLongitude(dateObj);
  const declination = declinationFromLongitude(solarLongitude + cycle * 2 * Math.PI);
  const halfArc = hourAngleAtHorizon(declination);
  const sunHourAngle = normalizeAngle((localHours(dateObj) - 12) * Math.PI / 12);
  const hourAngle = normalizeAngle(sunHourAngle - cycle * 2 * Math.PI);
  const halfDayHours = halfArc * 12 / Math.PI;
  const transitHours = 12 + cycle * 24;
  return {
    ...bodyState(declination, hourAngle, halfArc),
    cycle,
    transitHours: wrapHours(transitHours),
    riseHours: wrapHours(transitHours - halfDayHours),
    setHours: wrapHours(transitHours + halfDayHours)
  };
}

export function moonPhaseShape(dateObj) {
  const cycle = moonCycle(dateObj);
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

  let manualOffsetMs = 0;
  let latestSun = null;
  let latestMoon = null;

  const applyCurrentMoonPhase = dateObj => {
    const shape = moonPhaseShape(dateObj);
    moonLitPath.setAttribute('d', shape.d);
    moonLitPath.setAttribute('transform', shape.tiltDeg ? `rotate(${shape.tiltDeg})` : '');
    moonHaloGroup.setAttribute('opacity', shape.haloOpacity.toFixed(3));
  };

  const updateScene = current => {
    const sun = sunState(current);
    const moon = moonState(current);
    latestSun = sun;
    latestMoon = moon;

    const sunAlt = sun.sinAlt;
    const dayFactor = smoothstep(-0.18, 0.44, sunAlt);
    const twilightFactor = Math.exp(-Math.pow((sunAlt - 0.02) / 0.25, 2));
    const skyLightness = clamp(dayFactor * 1.15 + twilightFactor * 0.78, 0, 1);

    if (moon.aboveHorizon) {
      const moonHorizonFade = smoothstep(0, 0.12, moon.sinAlt);
      const moonLightnessOpacity = lerp(1, 0.1, skyLightness);
      moonGroup.setAttribute('transform', `translate(${moon.x.toFixed(2)}, ${moon.y.toFixed(2)})`);
      moonGroup.setAttribute('opacity', (moonHorizonFade * moonLightnessOpacity).toFixed(3));
    } else {
      moonGroup.setAttribute('transform', 'translate(-40, 190)');
      moonGroup.setAttribute('opacity', '0');
    }

    if (sun.aboveHorizon) {
      sunGroup.setAttribute('transform', `translate(${sun.x.toFixed(2)}, ${sun.y.toFixed(2)})`);
      sunGroup.setAttribute('opacity', '1');
    } else {
      sunGroup.setAttribute('transform', 'translate(-40, 190)');
      sunGroup.setAttribute('opacity', '0');
    }

    const handleBody = moon.aboveHorizon ? moon : sun.aboveHorizon ? sun : null;
    if (handleBody) {
      celestialHitHandle.setAttribute('transform', `translate(${handleBody.x.toFixed(2)}, ${handleBody.y.toFixed(2)})`);
      celestialHitHandle.setAttribute('opacity', '1');
    } else {
      celestialHitHandle.setAttribute('transform', 'translate(-100, -100)');
      celestialHitHandle.setAttribute('opacity', '0');
    }

    const horizonWeight = sun.aboveHorizon ? clamp(sun.sinAlt / sun.noonSinAlt, 0, 1) : 0;
    const elevation = horizonWeight;
    const sunDir = sun.aboveHorizon ? clamp(sun.progress * 2 - 1, -1, 1) : 0;
    const sunProgress = sun.aboveHorizon ? sun.progress : 0.5;
    const lightX = sun.aboveHorizon ? sun.x : 210;
    const lowSun = 1 - horizonWeight;

    skyBackdrop.setAttribute('opacity', skyLightness.toFixed(3));

    const skyBlend = smoothstep(0.14, 0.78, dayFactor);
    skyStop0.setAttribute('stop-color', rgbString(lerpRGB(PALETTE.skyTop.twilight, PALETTE.skyTop.day, skyBlend)));
    skyStop1.setAttribute('stop-color', rgbString(lerpRGB(PALETTE.skyMid.twilight, PALETTE.skyMid.day, skyBlend)));
    skyStop2.setAttribute('stop-color', rgbString(lerpRGB(PALETTE.skyHorizon.twilight, PALETTE.skyHorizon.day, skyBlend)));

    const cloudOpacity = smoothstep(0.32, 0.85, dayFactor);
    dayClouds.setAttribute('opacity', cloudOpacity.toFixed(3));

    const nightElementsOpacity = 1 - smoothstep(0.05, 0.55, skyLightness);
    starsGroup.setAttribute('opacity', nightElementsOpacity.toFixed(3));
    firefliesGroup.setAttribute('opacity', nightElementsOpacity.toFixed(3));

    const edgeOpacity = smoothstep(0.05, 0.55, skyLightness);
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
      const dist = Math.abs(treeX - lightX);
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

    const houseShadowOpacity = smoothstep(0.18, 0.72, sunAlt) * (sun.aboveHorizon ? horizonWeight : 0);
    houseShadow.setAttribute('opacity', houseShadowOpacity.toFixed(3));
    if (houseShadowOpacity > 0.005) {
      const houseDx = -sunDir * 34;
      const houseDy = 9 + (1 - elevation) * 7;
      houseShadow.setAttribute(
        'points',
        `182,146 247,146 ${(247 + houseDx).toFixed(1)},${(146 + houseDy).toFixed(1)} ${(182 + houseDx).toFixed(1)},${(146 + houseDy).toFixed(1)}`
      );
    }

    const treeShadowPresence = sun.aboveHorizon ? smoothstep(0.04, 0.28, sunAlt) : 0;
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
    const sunFromLeft = Math.max(0, -sunDir);
    const roofShadowShift = sun.aboveHorizon ? -sunDir * 16 * dayFactor : 0;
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
  let dragBodyKind = null;
  let dragStartClientX = 0;
  let dragStartBodyX = 0;
  let lastClientX = 0;

  const bodyAt = (kind, dateObj) => kind === 'moon' ? moonState(dateObj) : sunState(dateObj);

  const hoursPerSvgFor = (kind, state) => {
    const hourAngleRate = kind === 'moon' ? MOON_HOUR_ANGLE_RATE : SUN_HOUR_ANGLE_RATE;
    return (2 * state.halfArc) / (X_SPAN * hourAngleRate);
  };

  const moveDrag = clientX => {
    const rect = svgEl.getBoundingClientRect();
    if (!rect.width) return;
    const dxSvg = ((clientX - lastClientX) / rect.width) * SVG_VIEW_WIDTH;
    lastClientX = clientX;
    const current = new Date(Date.now() + manualOffsetMs);
    const state = bodyAt(dragBodyKind, current);
    manualOffsetMs += dxSvg * hoursPerSvgFor(dragBodyKind, state) * MS_PER_HOUR;
    syncSceneToTime();

    const pointerSvgX = dragStartBodyX + ((clientX - dragStartClientX) / rect.width) * SVG_VIEW_WIDTH;
    if (pointerSvgX < X_MIN || pointerSvgX > X_MIN + X_SPAN) return;
    for (let pass = 0; pass < 2; pass++) {
      const updated = bodyAt(dragBodyKind, new Date(Date.now() + manualOffsetMs));
      if (!updated.aboveHorizon) return;
      const error = pointerSvgX - updated.x;
      if (Math.abs(error) > X_SPAN * 0.25) return;
      if (Math.abs(error) < 0.01) return;
      manualOffsetMs += error * hoursPerSvgFor(dragBodyKind, updated) * MS_PER_HOUR;
      syncSceneToTime();
    }
  };

  const endDrag = () => {
    if (activePointerId === null) return;
    const pointerId = activePointerId;
    activePointerId = null;
    dragBodyKind = null;
    try {
      svgEl.releasePointerCapture(pointerId);
    } catch {}
    document.body.classList.remove('tavern-dragging');
    svgEl.classList.remove('tavern-celestial-hover');
  };

  const findCelestialBody = event => {
    const rect = svgEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const pointX = ((event.clientX - rect.left) / rect.width) * SVG_VIEW_WIDTH;
    const pointY = ((event.clientY - rect.top) / rect.height) * SVG_VIEW_HEIGHT;
    let best = null;
    let bestDistance = event.pointerType === 'touch' ? TOUCH_HIT_RADIUS : MOUSE_HIT_RADIUS;
    for (const [kind, body] of [['sun', latestSun], ['moon', latestMoon]]) {
      if (!body || !body.aboveHorizon) continue;
      const distance = Math.hypot(pointX - body.x, pointY - body.y);
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = { kind, body };
      }
    }
    return best;
  };

  const onPointerStart = event => {
    if (activePointerId !== null || !event.isPrimary) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const hit = findCelestialBody(event);
    if (!hit) return;
    event.preventDefault();
    activePointerId = event.pointerId;
    dragBodyKind = hit.kind;
    dragStartClientX = event.clientX;
    dragStartBodyX = hit.body.x;
    lastClientX = event.clientX;
    document.body.classList.add('tavern-dragging');
    try {
      svgEl.setPointerCapture(event.pointerId);
    } catch {}
  };

  const updateHover = event => {
    if (activePointerId !== null) return;
    svgEl.classList.toggle('tavern-celestial-hover', Boolean(findCelestialBody(event)));
  };

  const onHoverMove = event => {
    updateHover(event);
  };

  const onPointerLeave = () => {
    if (activePointerId === null) svgEl.classList.remove('tavern-celestial-hover');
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

  svgEl.addEventListener('pointerdown', onPointerStart);
  svgEl.addEventListener('pointermove', onHoverMove);
  svgEl.addEventListener('pointerleave', onPointerLeave);
  svgEl.addEventListener('lostpointercapture', onPointerEnd);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerEnd);
  window.addEventListener('pointercancel', onPointerEnd);
  window.addEventListener('blur', onWindowBlur);
  document.addEventListener('visibilitychange', onVisibilityChange);

  let lastMoonPhaseHour = Number.NaN;

  const syncSceneToTime = () => {
    const current = new Date(Date.now() + manualOffsetMs);
    const hour = Math.floor(current.getTime() / MS_PER_HOUR);
    if (hour !== lastMoonPhaseHour) {
      lastMoonPhaseHour = hour;
      applyCurrentMoonPhase(current);
    }
    updateScene(current);
  };

  const timer = setInterval(() => {
    if (activePointerId !== null) return;
    syncSceneToTime();
  }, 30000);

  syncSceneToTime();

  return () => {
    clearInterval(timer);
    svgEl.removeEventListener('pointerdown', onPointerStart);
    svgEl.removeEventListener('pointermove', onHoverMove);
    svgEl.removeEventListener('pointerleave', onPointerLeave);
    svgEl.removeEventListener('lostpointercapture', onPointerEnd);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerEnd);
    window.removeEventListener('pointercancel', onPointerEnd);
    window.removeEventListener('blur', onWindowBlur);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    endDrag();
  };
}
