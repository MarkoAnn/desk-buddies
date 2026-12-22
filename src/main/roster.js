'use strict';
// Готовые персонажи. Все модели CC0: их можно свободно использовать и передавать.
module.exports = [
  ['Cat', 'Котик'], ['Bunny', 'Зайка'], ['Frog', 'Лягушонок'], ['Mushnub', 'Грибочек'], ['PinkSlime', 'Слаймик'],
  ['Dragon', 'Дракончик'], ['Dino', 'Динозаврик'], ['Shiba', 'Шиба-ину'], ['Fox', 'Лисичка'], ['Husky', 'Хаски'],
  ['Deer', 'Оленёнок'], ['Alpaca', 'Альпака'], ['Pigeon', 'Голубь'], ['Chicken', 'Курочка'], ['MushroomKing', 'Грибной король'],
  ['Yeti', 'Йети'], ['Mage', 'Магичка'], ['Rogue', 'Разбойница'], ['Rogue_Hooded', 'В капюшоне'], ['Knight', 'Рыцарь'],
  ['Barbarian', 'Варвар'], ['Skeleton_Minion', 'Скелетик'], ['Skeleton_Mage', 'Скелет-маг'], ['Skeleton_Rogue', 'Скелет-плут'],
  ['Skeleton_Warrior', 'Скелет-воин'],
].map(([id, title]) => ({ id, title }));
