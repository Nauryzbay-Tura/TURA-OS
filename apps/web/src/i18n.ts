import { useEffect, useState } from 'react';

// RU is the source language. KK strings are a first draft — review by a native speaker is listed in TASKS.md.
const D = {
  ru: {
    today: 'Сегодня', patients: 'Пациенты', offers: 'Назначения', money: 'Финансы', profile: 'Профиль', home: 'Главная', schedule: 'Расписание', progress: 'Прогресс', documents: 'Документы', support: 'Поддержка',
    logout: 'Выйти', lang: 'Қазақша', currentCourse: 'Текущий курс', nextSession: 'Следующее занятие', sessionsDone: 'Проведено занятий', specialist: 'Специалист', goals: 'Реабилитационные цели',
    achievements: 'Подтверждённые достижения', homeTasks: 'Домашние задания', notifications: 'Уведомления', noData: 'Пока нет данных', baselineOnly: 'Исходный показатель — сравнение появится после повторной оценки',
    baseline: 'Исходно', current: 'Сейчас', change: 'Изменение', improved: 'Улучшение', worse: 'Ухудшение', noChange: 'Без изменений', higherBetter: 'больше — лучше', lowerBetter: 'меньше — лучше',
    paid: 'Оплачено', debt: 'Долг за проведённые занятия', upcoming: 'Предстоит оплатить', total: 'Сумма курсов', ask: 'Обратиться к координатору', send: 'Отправить', sent: 'Сообщение отправлено координатору',
    rate: 'Оцените курс', confirmedOnly: 'Показываются только данные, подтверждённые специалистами TURA.', download: 'Скачать PDF',
  },
  kk: {
    today: 'Бүгін', patients: 'Пациенттер', offers: 'Тағайындаулар', money: 'Қаржы', profile: 'Профиль', home: 'Басты бет', schedule: 'Кесте', progress: 'Прогресс', documents: 'Құжаттар', support: 'Қолдау',
    logout: 'Шығу', lang: 'Русский', currentCourse: 'Ағымдағы курс', nextSession: 'Келесі сабақ', sessionsDone: 'Өткізілген сабақтар', specialist: 'Маман', goals: 'Оңалту мақсаттары',
    achievements: 'Расталған жетістіктер', homeTasks: 'Үй тапсырмалары', notifications: 'Хабарламалар', noData: 'Әзірге деректер жоқ', baselineOnly: 'Бастапқы көрсеткіш — салыстыру қайта бағалаудан кейін пайда болады',
    baseline: 'Бастапқы', current: 'Қазір', change: 'Өзгеріс', improved: 'Жақсару', worse: 'Нашарлау', noChange: 'Өзгеріссіз', higherBetter: 'көп болса — жақсы', lowerBetter: 'аз болса — жақсы',
    paid: 'Төленді', debt: 'Өткізілген сабақтар үшін қарыз', upcoming: 'Алдағы төлем', total: 'Курстар сомасы', ask: 'Үйлестірушіге жазу', send: 'Жіберу', sent: 'Хабарлама үйлестірушіге жіберілді',
    rate: 'Курсты бағалаңыз', confirmedOnly: 'TURA мамандары растаған деректер ғана көрсетіледі.', download: 'PDF жүктеу',
  },
};
export type Lang = keyof typeof D;
export type Key = keyof typeof D.ru;
let current: Lang = 'ru';
const listeners = new Set<() => void>();
export const setLang = (l: Lang) => { current = l; document.documentElement.lang = l === 'kk' ? 'kk' : 'ru'; listeners.forEach((f) => f()); };
export function useT() {
  const [, force] = useState(0);
  useEffect(() => { const f = () => force((x) => x + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  return { t: (k: Key) => D[current][k] ?? D.ru[k], lang: current, toggle: () => setLang(current === 'ru' ? 'kk' : 'ru') };
}
