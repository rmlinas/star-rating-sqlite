export function rating(page, index = 0) {
  return page.locator('star-rating').nth(index);
}

export async function choose(widget, value) {
  await widget.locator('label').nth(value - 1).click();
}

export async function submit(widget) {
  await widget.locator('button[type="submit"]').click();
}
