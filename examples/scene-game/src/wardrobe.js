// Game scene runtime: wardrobe.
function hasWardrobe(person) {
  return Object.keys(person?.outfits ?? {}).length > 1;
}
function createWardrobe(host, { content, world, progress, refresh, feedback }) {
  let current = null;
  let portrait;
  let choices;
  let caption;
  let error;
  let drawn = null;
  const previewSize = new ResizeObserver(fitPreview);
  function fitPreview() {
    const canvas = portrait.querySelector(".wardrobe-art");
    if (!canvas) return;
    const width = portrait.clientWidth;
    const height = portrait.clientHeight;
    if (!width || !height) return;
    const scale = fitPortraitScale(width, height, content.artwork.portraitWidth);
    placePortrait(canvas, width, height, { center: width / 2, scale });
  }
  function close() {
    previewSize.unobserve(portrait);
    current = null;
    drawn = null;
    host.hidden = true;
    host.replaceChildren();
    refresh();
  }
  function apply() {
    if (!current) return;
    if (!assets.has(appearance().image)) {
      error.textContent = "這套服裝的素材尚未載入，已保留原本的選擇。";
      return;
    }
    if (!progress.chooseOutfit(current.id, current.draft)) {
      error.textContent = "這次換裝未能存檔。";
      return;
    }
    close();
    feedback("已套用造型選擇。");
  }
  function open(id) {
    const person = world.character(id);
    if (current || !hasWardrobe(person)) return;
    current = { id, draft: person.chosenOutfit ? outfitId(person, person.chosenOutfit) : null };
    portrait = element("div", "wardrobe-preview");
    caption = element("p", "wardrobe-caption");
    error = element("p", "wardrobe-error");
    error.setAttribute("role", "status");
    const title = element("h2", "", `${person.name}的換裝`);
    const choiceList = [[null, "依地點自動"], ...Object.entries(person.outfits).map(([key, value]) => [key, value.name])];
    choices = choiceList.map(([key, name]) => {
      const change = button(name, () => {
        current.draft = key;
        error.textContent = "";
        refresh();
      });
      return { key, change };
    });
    const options = element("div", "wardrobe-options");
    options.append(...choices.map(({ change }) => change));
    const actions = element("div", "wardrobe-actions");
    actions.append(button("套用造型", apply), button("取消換裝", close));
    const panel = element("section", "wardrobe-controls");
    panel.append(title, options, caption, error, actions);
    host.replaceChildren(portrait, panel);
    host.hidden = false;
    previewSize.observe(portrait);
    refresh();
    choices.find(({ key }) => key === current.draft)?.change.focus();
  }
  function appearance() {
    const person = world.character(current.id);
    const location = content.locations[world.locationFor(person)];
    const applied = resolveLocationOutfit(content, { ...person, chosenOutfit: current.draft }, location?.id);
    const preview = current.draft ?? applied.outfit ?? person.defaultOutfit;
    return { person, preview, applied: applied.outfit, image: outfitPicture(person, preview, moodExpression(person, person.outfits[preview]), assets.hasOriginal) };
  }
  function paint() {
    if (!current) return;
    const { person, preview, applied, image } = appearance();
    for (const { key, change } of choices) {
      change.setAttribute("aria-pressed", String(key === current.draft));
    }
    const text = [`預覽 ${person.outfits[preview].name}`];
    if (content.artwork.aliases[image]) text.push("目前使用暫代圖");
    if (preview !== applied) text.push(applied ? `目前地點指定 ${person.outfits[applied].name}` : "目前地點使用場景服裝");
    caption.textContent = text.join(" · ");
    const bitmap = assets.get(image);
    if (bitmap !== drawn || !portrait.childElementCount) {
      drawn = bitmap;
      portrait.replaceChildren(bitmap ? portraitCanvas(bitmap, "wardrobe-art") : avatar(person));
      fitPreview();
    }
    portrait.dataset.outfit = preview;
  }
  return {
    open,
    paint,
    wanted() {
      return current ? [content.artwork.atlas, appearance().image] : [];
    },
    get active() {
      return current !== null;
    }
  };
}
