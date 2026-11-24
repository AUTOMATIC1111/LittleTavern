export function normalizeGreetings(firstMes, alternateGreetings) {
  const greetings = [String(firstMes ?? '')];
  if (Array.isArray(alternateGreetings)) {
    greetings.push(...alternateGreetings.map(greeting => String(greeting ?? '')));
  }
  return greetings.filter(greeting => greeting.trim());
}

export function createGreetingMessage(characterName, greetings, speaker = null) {
  const sendDate = new Date().toISOString();
  const info = greetings.map(() => ({
    send_date: sendDate,
    extra: speaker ? { speaker: { id: speaker.id, name: speaker.name } } : {}
  }));
  return {
    name: characterName,
    is_user: false,
    is_system: false,
    send_date: sendDate,
    mes: greetings[0],
    extra: {},
    swipes: [...greetings],
    swipe_id: 0,
    swipe_info: info
  };
}
