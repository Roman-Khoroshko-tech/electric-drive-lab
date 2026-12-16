# Electric Drive Lab

Вебколекція інтерактивних демонстраторів електротехнічних та електромеханічних процесів. Спрощені фізичні моделі, повзунки, графіки та схеми пояснюють явища. Для детального моделювання й еталонних розрахунків використовуємо OpenModelica.

## Каталог модулів

Головна сторінка `index.html` містить каталог готових модулів. Кожен модуль має окрему сторінку з прямим посиланням і переходом назад до каталогу. Стилі й налаштування теми спільні для всього сайту.

[Повторне включення асинхронного двигуна після вибігу](motor-reclose.html) показує, як пауза після відключення й тривалість вибігу змінюють залишкову ЕРС, фазовий зсув, струми, момент і швидкість Lafert AMHE 112M BA2 з насосним навантаженням. Початковий режим обчислює вибіг з усталеної робочої точки під дією насоса. Для порівняння можна увімкнути лінійний вибіг із заданим часом зупинки. Прямий пуск зі стоянки отримує ту саму фазу мережі.

## Локальний запуск

Для відкриття подвійним кліком виконайте `npm run build` і відкрийте `dist/motor-reclose-offline.html`. Автономний файл містить стилі, модель і графіки та працює окремо від решти проєкту.

Потрібні Node.js 24 або новіший та npm. Застосунок використовує браузерні ES-модулі та Web Worker. Зовнішніх залежностей під час роботи немає.

```sh
npm ci
npm run dev
npm test
npm run build
npm run preview
```

Локальна розробка доступна за адресою [http://127.0.0.1:5173/electric-drive-lab/](http://127.0.0.1:5173/electric-drive-lab/), перегляд статичної збірки `dist/` — за адресою [http://127.0.0.1:4173/electric-drive-lab/](http://127.0.0.1:4173/electric-drive-lab/).

Вебсторінка `motor-reclose.html` завантажує модулі через HTTP. `npm run preview` відтворює публікацію під префіксом `/electric-drive-lab/`.

## GitHub Pages

[Робочий процес публікації](.github/workflows/pages.yml) запускається автоматично після кожного push у `main`. GitHub Pages отримує вміст `dist/` лише після успішних `npm test` і `npm run build`. Для повторної публікації без нового коміту виберіть **Actions → Publish GitHub Pages → Run workflow** та гілку `main`. [Інструкція GitHub](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site#publishing-with-a-custom-github-actions-workflow)

## Верифікація

- `npm test` перевіряє математичну модель, зокрема насосний режим за допомогою оберненої Γ-схеми та рядів Тейлора.
- `npm run test:browser` перевіряє дані, криві Canvas і типові відмови в Chromium. За потреби задайте шлях до Edge або Chrome у змінній `LAB_BROWSER`.
- `npm run verify:openmodelica` зіставляє дев’ять сценаріїв лінійного вибігу та прямого пуску із незалежною моделлю MSL 4.1.0. Компілятор `omc` має бути в `PATH` або заданий через `LAB_OMC`. Щоб указати локальний каталог бібліотек Modelica, використайте `LAB_MSL`.

## Документація

- [Правила роботи в репозиторії](AGENTS.md)
- [Етапи й критерії приймання](ROADMAP.md)
- [Журнал змін](CHANGELOG.md)
- [Архітектура, стек і аудит](docs/architecture/ARCHITECTURE.md)
- [Інтеграція Engineering Tools UI Kit](docs/architecture/UI_INTEGRATION.md)
- [Модель повторного включення](docs/models/MOTOR_RECLOSE.md)
- [Звіт про перевірки демонстратора](docs/verification/MOTOR_RECLOSE_REPORT.md)
- [Аудит повторного включення, таблиці й графіки](docs/verification/RECLOSE_AUDIT.md)
- [План верифікації та валідації](docs/verification/VERIFICATION_PLAN.md)
- [Стандарт документування фізичних моделей](docs/models/MODEL_DOCUMENTATION_STANDARD.md)
