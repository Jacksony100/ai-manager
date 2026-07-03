# Contributing / Как внести вклад

Спасибо за интерес к **AI Manager**! PR и issue приветствуются.

## Локальная настройка

```bash
git clone https://github.com/Jacksony100/ai-manager.git
cd ai-manager
npm install
cp .env.example .env          # PowerShell: Copy-Item .env.example .env
docker compose up -d          # Postgres + Redis
npm run prisma:generate
npm run prisma:deploy
npm run catalog:seed          # демо-каталог услуг
npm run portfolio:seed        # демо-кейсы
npm run dev
```

Секреты держим **только** локально: `.env` и `.env.local` уже в `.gitignore`.
Никогда не коммитьте токены, ключи и реальные экспорты переписок.

## Перед PR обязательно

```bash
npm run lint
npm run typecheck
npm run test
npm run build
```

CI прогонит то же самое — PR с красным CI не мёржим.

## Правила

- **Ветки:** `feat/...`, `fix/...`, `docs/...`, `chore/...`.
- **Коммиты:** [Conventional Commits](https://www.conventionalcommits.org/ru/) — например `feat(payments): добавить СБП` или `fix(humanizer): не терять @handle`.
- Меняете поведение — добавьте/обновите тесты (`tests/`, Vitest).
- Меняете схему БД — только через миграцию Prisma (`prisma/migrations/`), не правьте схему «молча».
- Обновляете фичи/флаги — обновите `README.md` и `CHANGELOG.md` (секция `Unreleased`).
- Держите ответы клиенту без утечек: не ослабляйте reply-валидатор и honesty boundary.

## Идеи и обсуждения

Не уверены, зайдёт ли идея? Откройте issue с типом *feature request* до того, как писать код — обсудим подход.
