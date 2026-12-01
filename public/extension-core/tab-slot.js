export function tabSlot() {
  let settle;
  let provided = false;
  const promise = new Promise(resolve => {
    settle = value => {
      provided = true;
      resolve(value);
    };
  });

  return {
    promise,
    provide(tab) {
      if (provided) throw new Error('Tab slot is already provided');
      settle(tab);
    }
  };
}
