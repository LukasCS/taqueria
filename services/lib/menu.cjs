// What the taqueria sells, what each taco needs, and what is in the pantry at opening time.
const MENU = {
  pastor: { price: 3200, needs: { tortilla: 2, pork: 1, pineapple: 1 } },
  carnitas: { price: 3000, needs: { tortilla: 2, pork: 2 } },
  veggie: { price: 2600, needs: { tortilla: 2, beans: 1, cheese: 1 } },
};

const OPENING_STOCK = { tortilla: 200000, pork: 150000, beans: 50000, cheese: 50000, pineapple: Number(process.env.PINEAPPLE || 400) };

/** The price and the ingredients of an order. Throws on anything that is not on the menu. */
function cost(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 6) throw new Error('an order has 1 to 6 lines');
  let total = 0;
  const needs = {};
  for (const { taco, qty } of items) {
    if (!Object.hasOwn(MENU, taco)) throw new Error(`not on the menu: ${taco}`);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) throw new Error('a quantity is a whole number from 1 to 20');
    total += MENU[taco].price * qty;
    for (const [ingredient, each] of Object.entries(MENU[taco].needs)) needs[ingredient] = (needs[ingredient] || 0) + each * qty;
  }
  return { total, needs };
}

module.exports = { MENU, OPENING_STOCK, cost };
