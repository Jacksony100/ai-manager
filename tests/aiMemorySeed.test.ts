import { describe, expect, it } from 'vitest';
import {
  buildDemoMemorySeedPlan,
  DEMO_ACTIVE_KB,
  sanitizeDemoMemorySeed,
} from '../src/memory/aiMemorySeed';

const RAW_SEED = `
# AI memory seed

## 1. Главная идентичность проекта
Digital-студия. Строго не использовать старый серый оффер про читы, cheat и накрутку.

## 2. Основной оффер
Основной входной оффер — бесплатный аудит.

## 3. Услуги, которые продаём
- сайты;
- CRM;
- AI-сервисы;
- mini apps.

## 4. Портфолио — главный источник
Портфолио: https://example.com/

## 5. Кейсы портфолио
### Nova Marketing AI
AI Marketing OS · CRM · автоматизация.

### Bistro OS
Private / NDA · Miniapp · CRM.

## 6. Как выбирать кейсы под запрос клиента
Если клиент просит AI: Nova Marketing AI; ChiefBot.

## 7. Готовые ответы на запрос портфолио
Да, конечно. Портфолио можно посмотреть здесь: https://example.com/

## 8. Возврат к продаже после портфолио
После ответа на портфолио AI всегда должен мягко вернуть клиента к следующему шагу.

## 9. Срочные уведомления — когда звать менеджера
Critical: клиент просит человека, жалоба, оплатил, но оплата не подтверждена.
Urgent: готов оплатить, просит счёт, срочно.

## 10. Нельзя
Нельзя придумывать кейсы и обещать точные сроки без вводных.
`;

const CUSTOMER_DEMO_SCOPE = `
# Демонстрационный scope для заказчика — AI-менеджер услуг, портфолио, оплаты и срочные уведомления

## 1. Идея продукта
AI-менеджер отвечает клиентам в Telegram Business от лица проекта, но с управляемым деловым стилем.
Он понимает нишу, задаёт уточняющие вопросы, предлагает бесплатный аудит, показывает услуги и портфолио.

## 2. Что будет в панели управления
### Услуги / товарки
- карточки услуг;
- цены: бесплатно / фикс / от / диапазон / по запросу;
- ЮKassa / перевод / СБП по каждой услуге.

### AI-менеджер
- режим: выключен / черновики / автоответ;
- стиль общения: деловой дружелюбный;
- обращаться на «вы».

### Оплаты
- включить/выключить ЮKassa;
- включить/выключить перевод;
- включить/выключить СБП;
- требовать чек.

## 3. Как AI отвечает на портфолио
Портфолио можно посмотреть здесь: https://example.com/
Если ниша AI / CRM уже известна, AI показывает Nova Marketing AI, ChiefBot и Atlas CRM.

## 4. Какие кейсы будут в базе
- Nova Marketing AI — AI Marketing OS, CRM, автоматизация.
- ChiefBot — AI Chief of Staff, Telegram mini app, CRM.
- OpenKit — open-source/web automation пример.
- Bistro OS — private/NDA miniapp, CRM, заказы, лояльность.

## 5. Срочные уведомления: зачем нужны
AI создаёт urgent alert, если клиент просит человека, пишет про оплату, договор, NDA, возврат или претензию.

## 6. Сценарии демонстрации
### Сценарий 3 — цена и смета
AI подбирает услуги из каталога и формирует примерный диапазон.

### Сценарий 4 — оплата
Клиент: Ок, оплачиваем.
AI предлагает только включённые способы оплаты и при переводе просит чек.

### Сценарий 5 — urgent
AI создаёт critical alert и отвечает клиенту: «Передал менеджеру на ручную проверку».

## 7. Что нужно заполнить перед показом
- актуальные услуги и цены;
- включённые способы оплаты;
- threshold urgent-уведомлений.

## 8. Acceptance criteria для заказчика
- AI показывает портфолио по запросу;
- AI формирует предварительную смету из услуг;
- AI создаёт urgent alert при рисковом сообщении.

## 9. Формулировка для продажи заказчику
Мы делаем управляемого AI-менеджера продаж, которого можно настраивать из панели.
`;

describe('Demo AI memory seed', () => {
  it('keeps the active KB compact and anchored to the current portfolio/source of truth', () => {
    expect(DEMO_ACTIVE_KB).toContain('https://example.com/');
    expect(DEMO_ACTIVE_KB).toContain('бесплатный аудит');
    expect(DEMO_ACTIVE_KB).toContain('Срочно звать менеджера');
    expect(DEMO_ACTIVE_KB.length).toBeLessThan(6000);
  });

  it('sanitizes forbidden old/grey context before it can enter memory', () => {
    const sanitized = sanitizeDemoMemorySeed(RAW_SEED);
    expect(sanitized.toLowerCase()).not.toMatch(/чит|cheat|накрут|нелегал/);
    expect(sanitized).not.toContain('серый оффер');
    expect(sanitized).toContain('Nova Marketing AI');
    expect(sanitized).toContain('Bistro OS');
  });

  it('builds MemoryDocument namespaces and runtime StyleChunk types from the seed', () => {
    const plan = buildDemoMemorySeedPlan(RAW_SEED);

    expect(plan.documents.map((d) => d.namespace).sort()).toEqual(['case', 'kb', 'objection', 'policy']);
    expect(plan.styleChunks.map((c) => c.type).sort()).toEqual([
      'objection',
      'playbook',
      'rule',
      'service',
      'service',
    ]);
  });

  it('preserves portfolio and urgent guidance in retrievable chunks', () => {
    const plan = buildDemoMemorySeedPlan(RAW_SEED);
    const blob = plan.styleChunks.map((c) => c.content).join('\n\n');

    expect(blob).toContain('https://example.com/');
    expect(blob).toContain('Nova Marketing AI');
    expect(blob).toContain('оплата не подтверждена');
    expect(blob.toLowerCase()).not.toMatch(/cheat|накрут|читы/);
  });

  it('maps the customer demo scope into services, portfolio and urgent memory buckets', () => {
    const plan = buildDemoMemorySeedPlan(CUSTOMER_DEMO_SCOPE);
    const service = plan.styleChunks.find((c) => c.title === 'Demo services');
    const portfolio = plan.styleChunks.find((c) => c.title === 'Demo portfolio cases');
    const urgent = plan.styleChunks.find((c) => c.title === 'Urgent handoff and forbidden context');
    const policy = plan.documents.find((d) => d.namespace === 'policy');
    const blob = plan.styleChunks.map((c) => c.content).join('\n\n');

    expect(service?.content).toContain('карточки услуг');
    expect(service?.content).toContain('Ок, оплачиваем');
    expect(portfolio?.content).toContain('https://example.com/');
    expect(portfolio?.content).toContain('Nova Marketing AI');
    expect(urgent?.content).toContain('critical alert');
    expect(urgent?.content).toContain('Передал менеджеру');
    expect(policy?.content).toContain('Acceptance criteria');
    expect(blob.toLowerCase()).not.toMatch(/cheat|накрут|читы/);
  });
});
