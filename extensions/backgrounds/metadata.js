export const NON_SCENE_BACKGROUNDS = new Set(['_black.jpg', '_white.jpg', '__transparent.png']);

export const BACKGROUND_DESCRIPTIONS = new Map([
  ['bedroom clean.jpg', 'bedroom clean tidy simple room, plain walls, bed, minimalist interior'],
  ['bedroom cyberpunk.jpg', 'bedroom cyberpunk futuristic apartment with neon lights, sci-fi room'],
  ['bedroom red.jpg', 'bedroom red bedroom with deep red walls, warm dim lighting'],
  ['bedroom tatami.jpg', 'bedroom tatami traditional japanese room with tatami mats, futon, shoji screens'],
  ['cityscape medieval market.jpg', 'cityscape medieval market bustling fantasy town square, courtyard, street, stone buildings, market stalls, daytime'],
  ['cityscape medieval night.jpg', 'cityscape medieval night fantasy city at night, castle town, courtyard, stone walls, street, moonlight, lanterns'],
  ['cityscape postapoc.jpg', 'cityscape postapoc ruined abandoned post-apocalyptic city, destroyed buildings, rubble, wasteland'],
  ['forest treehouse.jpg', 'forest treehouse dark magical forest with tall trees, wooden treehouse, green canopy, forest clearing, woodland'],
  ['japan classroom side.jpg', 'japan classroom side view of a japanese school classroom, desks, blackboard'],
  ['japan classroom.jpg', 'japan classroom japanese school classroom from the front, desks, blackboard, window'],
  ['japan path cherry blossom.jpg', 'japan path cherry blossom spring path lined with cherry blossom trees, pink petals, sakura'],
  ['japan university.jpg', 'japan university japanese university campus, lecture hall, school building'],
  ['landscape autumn great tree.jpg', 'landscape autumn great tree large tree with orange autumn leaves, fall forest, golden light'],
  ['landscape beach day.jpg', 'landscape beach day sunny sandy beach, ocean waves, blue sky, daytime'],
  ['landscape beach night.jpg', 'landscape beach night beach at night, dark ocean, shore, stars'],
  ['landscape mountain lake.jpg', 'landscape mountain lake calm lake surrounded by mountains, alpine scenery'],
  ['landscape postapoc.jpg', 'landscape postapoc post-apocalyptic wasteland, ruined landscape, barren radioactive desert'],
  ['landscape winter lake house.jpg', 'landscape winter lake house snowy winter cabin beside a frozen lake, snow covered pine trees'],
  ['royal.jpg', 'royal royal throne room, castle hall, palace courtyard, ornate interior, red carpet'],
  ['tavern day.jpg', 'tavern day cozy medieval fantasy tavern interior, inn, wooden tables, fireplace, daytime']
]);

export function labelFor(file) {
  return file
    .replace(/\.[^.]+$/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^./, character => character.toUpperCase());
}

export function descriptionFor(image) {
  if (image.source === 'bundled' && BACKGROUND_DESCRIPTIONS.has(image.name)) {
    return BACKGROUND_DESCRIPTIONS.get(image.name);
  }
  return labelFor(image.name);
}
