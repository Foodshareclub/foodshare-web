/**
 * Russian Translations / Русские переводы
 */

export const ru = {
  // Welcome & Start
  welcome: {
    title: "🍽️ <b>Добро пожаловать в FoodShare бот!</b>",
    welcomeBack: "С возвращением!",
    subtitle: "🌍 <i>Вместе мы сокращаем пищевые отходы и строим сообщество</i>",
    disclosure: "<b>🤖 Вы общаетесь с автоматическим ассистентом FoodShare, а не с человеком.</b>",
    whatCanDo: "<b>🎯 Что может этот бот:</b>",
    shareFood: "🍎 <b>Поделиться едой</b> - Разместите излишки еды с помощью нашей формы",
    findFood: "🔍 <b>Найти еду</b> - Найдите доступную еду рядом",
    trackImpact: "📊 <b>Отслеживать влияние</b> - Посмотрите свой вклад в экологию",
    joinCommunity: "🏆 <b>Присоединиться к сообществу</b> - Общайтесь с местными участниками",
    quickCommands: "<b>📱 Быстрые команды:</b>\n/share • /find • /impact • /help",
    accountReady: "Ваш аккаунт подтвержден и готов!",
    quickActions: "Быстрые действия",
    shareAction: "Поделиться",
    shareDesc: "Разместить излишки еды",
    findAction: "Найти",
    findDesc: "Искать еду",
    nearbyAction: "Рядом",
    nearbyDesc: "Просмотреть местную еду",
    impactAction: "Влияние",
    impactDesc: "Посмотреть вашу статистику",
    helpHint: "Используйте кнопки ниже или напишите /help для всех команд",
  },

  // Authentication
  auth: {
    invalidEmailTitle: "Неверный формат email",
    invalidEmailMessage: "Пожалуйста, отправьте действительный адрес электронной почты.",
    emailAlreadyLinkedTitle: "Email уже привязан",
    emailAlreadyLinkedMessage:
      "Этот email уже привязан к другому Telegram аккаунту.\n\nЕсли это ваш аккаунт, пожалуйста, свяжитесь с поддержкой.",
    accountReady: "Аккаунт готов",
    alreadyVerified: "Ваш аккаунт уже подтвержден и готов к использованию!",
    signInTitle: "Вход с Email",
    accountFound: "Аккаунт найден!",
    signInMessage: "Отлично! Мы нашли ваш аккаунт FoodShare.",
    checkInbox: "Проверьте вашу почту!",
    codeEmailSent: "Мы отправили 6-значный код подтверждения на вашу почту.",
    enterCodeToSignIn: "Введите код ниже, чтобы войти и подключить ваш Telegram аккаунт.",
    afterSignIn: "После входа вы сможете",
    accessPosts: "Получить доступ ко всем вашим объявлениям",
    manageMessages: "Управлять сообщениями через Telegram",
    trackImpact: "Отслеживать ваше влияние на ходу",
    codeExpires: "Код действителен 15 минут",
    resendHint: "Напишите /resend если не получили код",
    emailDeliveryFailedTitle: "Ошибка отправки email",
    emailDeliveryFailedMessage:
      "Мы не смогли отправить письмо с подтверждением.\n\nПожалуйста, попробуйте снова через некоторое время или свяжитесь с поддержкой.",
    completeRegistrationTitle: "Завершите регистрацию",
    completeRegistrationMessage: "Мы нашли ваш аккаунт FoodShare, который требует подтверждения.",
    codeEmailSentComplete: "Мы отправили 6-значный код подтверждения для завершения регистрации.",
    enterCodeToVerify: "Введите код ниже для подтверждения и привязки вашего Telegram аккаунта.",
    afterVerification: "После подтверждения вы сможете",
    shareFood: "Делиться излишками еды",
    findFood: "Находить еду рядом",
    registrationFailedTitle: "Ошибка регистрации",
    registrationFailedMessage:
      "Мы не смогли создать ваш аккаунт.\n\nПожалуйста, попробуйте снова или свяжитесь с поддержкой.",
    verifyEmailTitle: "Подтвердите ваш Email",
    accountCreated: "Аккаунт создан!",
    codeSentTo: "6-значный код был отправлен на:",
    joinRevolution: "Присоединяйтесь к революции обмена едой!",
    reduceWaste: "Сокращайте пищевые отходы",
    getStarted: "Начать",
    newUser: "Новый пользователь?",
    sendEmailToRegister: "Отправьте свой email для регистрации",
    haveAccount: "Уже есть аккаунт?",
    sendEmailToSignIn: "Отправьте ваш зарегистрированный email для входа",
    selectLanguage: "Выберите ваш язык",
  },

  // Language
  language: {
    changed: "Язык изменен",
    selectedLanguage: "Выбранный язык",
    continueMessage: "Давайте продолжим вашу регистрацию!",
    selectTitle: "Выбор языка",
    selectMessage: "Выберите предпочитаемый язык для бота:",
  },

  // Share Food
  share: {
    title: "🍎 <b>Поделиться едой с FoodShare</b>",
    chooseMethod: "Выберите, как вы хотите разместить еду:",
    webFormRecommended: "🌟 <b>Рекомендуется:</b> Используйте нашу красивую веб-форму",
    chatAlternative: "💬 <b>Альтернатива:</b> Поделиться через чат",
    webFormFaster: "<i>Веб-форма быстрее и удобнее!</i>",
    openFormButton: "🍎 Открыть форму",
    useChatButton: "📱 Использовать чат",

    // Chat flow
    step1Photo:
      "📸 <b>Шаг 1 из 3: Фото</b>\n\nОтправьте мне фото еды, которой хотите поделиться.\n\n💡 <i>Совет: Хорошие фото привлекают больше внимания!</i>\n\nНапишите /cancel для отмены",
    step2Description:
      "✅ <b>Фото получено!</b>\n\n📝 <b>Шаг 2 из 3: Описание</b>\n\nРасскажите людям о вашей еде:\n• Что это?\n• Сколько?\n• Особые примечания?\n\n━━━━━━━━━━━━━━━━━━━━\n\n<b>Пример:</b>\n<i>Свежие яблоки из моего сада\n\nОколо 2кг органических яблок.\nОтлично подходят для еды или выпечки.\nДоступны для самовывоза сегодня до 18:00.</i>\n\n━━━━━━━━━━━━━━━━━━━━\n\nНапишите описание:",
    step3Location:
      '✅ <b>Описание сохранено!</b>\n\n📍 <b>Шаг 3 из 3: Местоположение</b>\n\nГде люди могут забрать еду?\n\n━━━━━━━━━━━━━━━━━━━━\n\n<b>Варианты:</b>\n\n📝 <b>Введите адрес:</b>\n<i>"Прага 1, Вацлавская площадь"</i>\n\n📱 <b>Поделиться GPS:</b>\n<i>Используйте кнопку местоположения Telegram</i>\n\n⏭️ <b>Пропустить:</b>\n<i>Напишите "skip" чтобы использовать местоположение из профиля</i>\n\n━━━━━━━━━━━━━━━━━━━━\n\nВведите местоположение:',
    lookingUpLocation: "📍 Ищу местоположение...",
    locationNotFound:
      '❌ Не удалось найти это местоположение. Попробуйте:\n• Более конкретный адрес\n• Название города (например, "Прага")\n• Напишите "skip" для использования местоположения из профиля\n• Или /cancel для отмены',
    success:
      '🎉 <b>Еда успешно размещена!</b>\n\nВаша еда теперь доступна для сообщества.\n\n🔗 <a href="{url}">Посмотреть ваше объявление</a>{locationNote}\n\nСпасибо за сокращение пищевых отходов! 🌍',
    noLocationNote:
      "\n\n⚠️ <i>Примечание: Местоположение не указано. Добавьте местоположение с мобильного или на сайте для лучшей видимости.</i>",
    linkAccountFirst:
      '❌ Пожалуйста, сначала привяжите свой Telegram аккаунт на FoodShare:\n🔗 <a href="{url}">Привязать аккаунт</a>',
  },

  // Find Food
  find: {
    title: "🔍 <b>Найдено {count} продуктов:</b>",
    noFood: "Сейчас нет доступной еды. Будьте первым, кто поделится! Используйте /share",
    noMatch: 'Еда по запросу "{query}" не найдена. Попробуйте другой поиск!',
  },

  // Profile & Impact
  profile: {
    title: "👤 <b>Ваш профиль</b>",
    manageOnWebsite: 'Управляйте своим профилем на сайте:\n🔗 <a href="{url}">Открыть профиль</a>',
  },

  impact: {
    title: "🌍 <b>Ваше влияние на экологию</b>",
    foodShared: "🍎 Еды поделились: {count} раз",
    foodClaimed: "🎯 Еды получили: {count} раз",
    wastePrevented: "♻️ Отходов предотвращено: {kg}кг",
    co2Saved: "🌱 CO2 сэкономлено: {kg}кг",
    moneySaved: "💰 Ценность сохранена: ${amount}",
    memberSince: "📅 Участник с: {date}",
    badges: "🏅 <b>Значки:</b> {badges}",
  },

  // Stats & Leaderboard
  stats: {
    title: "📊 <b>Ваша статистика</b>",
    messages: "💬 Сообщений: {count}",
    commands: "⚡ Команд: {count}",
    lastActive: "🕐 Последняя активность: {date}",
    noStatsYet: "📊 Статистика пока не найдена. Начните делиться едой, чтобы создать статистику!",
    linkAccountFirst:
      '❌ Пожалуйста, сначала привяжите свой Telegram аккаунт на FoodShare:\n🔗 <a href="{url}">Привязать аккаунт</a>',
  },

  leaderboard: {
    title: "🏆 <b>Топ участников</b>",
    noData: "🏆 Данные таблицы лидеров пока недоступны. Станьте первым, кто поделится едой!",
  },

  // Help
  help: {
    title: "🍽️ <b>FoodShare бот - Все команды</b>",
    foodSharing: "<b>🍎 Обмен едой:</b>",
    shareCmd: "/share - Поделиться излишками еды",
    findCmd: "/find [продукт] - Поиск еды",
    nearbyCmd: "/nearby - Еда рядом с вами",
    profileSection: "<b>👤 Профиль:</b>",
    profileCmd: "/profile - Просмотр/редактирование профиля",
    impactCmd: "/impact - Ваше влияние на экологию",
    communitySection: "<b>📊 Сообщество:</b>",
    statsCmd: "/stats - Ваша статистика активности",
    leaderboardCmd: "/leaderboard - Топ участников",
    otherSection: "<b>ℹ️ Другое:</b>",
    languageCmd: "/language - Изменить язык",
    helpCmd: "/help - Показать это сообщение",
    cancelCmd: "/cancel - Отменить текущее действие",
    tip: "<i>Совет: Используйте кнопки ниже для быстрых действий!</i>",
  },

  // Common
  common: {
    example: "Пример",
    email: "Email",
    back: "« Назад",
    cancel: "❌ Действие отменено.",
    error: "❌ Ошибка: {message}",
    comingSoon:
      "📍 <b>Еда рядом</b>\n\nЭта функция скоро появится! Используйте /find чтобы увидеть всю доступную еду.",
  },

  // Buttons
  buttons: {
    shareFood: "Поделиться едой",
    findFood: "Найти еду",
    nearbyFood: "Еда рядом",
    myProfile: "Мой профиль",
    myStats: "Моё влияние",
    leaderboard: "Таблица лидеров",
    openFoodShare: "Открыть FoodShare",
  },

  // Menu (persistent keyboard)
  menu: {
    shareFood: "🍎 Поделиться",
    findFood: "🔍 Найти",
    nearby: "📍 Рядом",
    profile: "👤 Профиль",
    impact: "🌍 Влияние",
    stats: "📊 Статистика",
    help: "❓ Помощь",
    language: "🌐 Язык",
    leaderboard: "🏆 Лидеры",
  },
};
