// Dump-derived parity fixture for M-014 ReferenceData.
// Source evidence: sup_conf_xml/Configuration.xml (Enum child-object order) and
// sup_conf_xml/Enums/<EnumName>.xml (Name, ru Synonym, EnumValue uuid, declaration order).
// Generated transcription of the read-only SUP 2.05 dump; never edit to match code.

export interface EnumDumpValueFixture {
  readonly name: string;
  readonly label: string;
  readonly sourceUuid: string;
}

export interface EnumDumpFixture {
  readonly name: string;
  readonly label: string;
  readonly sourceUuid: string;
  readonly values: readonly EnumDumpValueFixture[];
}

export const SUP_ENUM_DUMP_FIXTURE: readonly EnumDumpFixture[] = [
  {
    name: "ВидНастройкиАутентификацииSMTP",
    label: "Вид настройки аутентификации SMTP",
    sourceUuid: "62d1ded0-fc4a-4c5e-a59c-b565f382fb73",
    values: [
      { name: "Нет", label: "Нет", sourceUuid: "e6bb92b8-d11d-4d15-9d22-c6ee18e4c929" },
      { name: "ПолучатьССервера", label: "Получать с сервера", sourceUuid: "dcc72ba4-4733-4965-85b4-fb70d7d54685" },
      { name: "РучнаяНастройка", label: "Ручная настройка", sourceUuid: "637ce4ad-bca6-4448-b9ef-7e7b444bc3b6" },
    ],
  },
  {
    name: "ВидСодержимогоВходящегоПисьма",
    label: "Вид содержимого входящего письма",
    sourceUuid: "c8176eec-4418-4d27-9493-4ba74d0a4b83",
    values: [
      { name: "Текст", label: "Текст", sourceUuid: "c13ead4d-94a8-47a3-98df-06c62d3dbb1c" },
      { name: "HTML", label: "HTML", sourceUuid: "565765e8-be8e-487c-88a8-c3ab8d801a3c" },
    ],
  },
  {
    name: "ПоддержкаРазработка",
    label: "Поддержка разработка",
    sourceUuid: "86453da1-6943-4232-9db0-0e5b43957181",
    values: [
      { name: "Поддержка", label: "Поддержка", sourceUuid: "babb2bbc-5184-4751-9e0a-0af7ea33eddb" },
      { name: "Разработка", label: "Разработка", sourceUuid: "679eb496-30d9-4918-becf-7ce377980c56" },
    ],
  },
  {
    name: "ПолФизическогоЛица",
    label: "Пол физического лица",
    sourceUuid: "c35904cf-4954-434e-96fd-5ca537a88c66",
    values: [
      { name: "Мужской", label: "Мужской", sourceUuid: "5545798f-72dc-4630-a5ba-88039f4bfe3c" },
      { name: "Женский", label: "Женский", sourceUuid: "f293ac4b-91ed-4c97-90b3-bfe98c983a0f" },
    ],
  },
  {
    name: "ПраваНаСервере",
    label: "Права на сервере",
    sourceUuid: "7a7cbc3c-0722-49d3-8a38-b3ddf5a48bb5",
    values: [
      { name: "Администратор", label: "Администратор", sourceUuid: "b4ad609d-a0c5-491b-9cb0-6a2d1f01ba65" },
      { name: "Пользователь", label: "Пользователь", sourceUuid: "5164fe17-9e2e-4ca3-86f1-5e83795aa981" },
      { name: "Клиент", label: "Клиент", sourceUuid: "57d8edc6-f8ce-417d-90c1-d2b0b766e8d7" },
    ],
  },
  {
    name: "ПриоритетыЗадач",
    label: "Приоритеты задач",
    sourceUuid: "1c9a6dff-ec08-4b44-9e07-59a032d53026",
    values: [
      { name: "Высокий", label: "1", sourceUuid: "72631e14-ed36-43f1-9298-34d292c20f2b" },
      { name: "Нормальный", label: "2", sourceUuid: "ee173931-2d86-4b10-974f-9bf9812d3f67" },
      { name: "Низкий", label: "3", sourceUuid: "a860fbd1-b961-4029-9711-ec27d8b0eb2f" },
      { name: "Отложено", label: "4", sourceUuid: "6b71c84e-b02a-4eaa-b7bc-dfb0d4978ab1" },
    ],
  },
  {
    name: "ПричиныАннулированияЗадачи",
    label: "Причины аннулирования задачи",
    sourceUuid: "1203674a-fc90-45cc-84d7-9c74ffb3fbb5",
    values: [
      { name: "ОшибкаПроекта", label: "Ошибка проекта", sourceUuid: "545bbcbf-bd8f-4736-9216-62c345eb3bd8" },
      { name: "ОтказКлиента", label: "Отказ клиента", sourceUuid: "6feeb217-b778-4919-bad0-2cb8f93f9be5" },
      { name: "Дубль", label: "Дубль", sourceUuid: "1bac60eb-cdd4-4296-8b1d-5f0f936dec61" },
      { name: "ТехническиНевозможно", label: "Технически невозможно", sourceUuid: "85d8e922-6e1a-4e9a-a925-14da28e63df0" },
      { name: "МоральноУстарела", label: "Морально устарела", sourceUuid: "d27f6960-b2cc-40e6-8dbe-917438785c32" },
      { name: "НайденаАльтернатива", label: "Найдена альтернатива", sourceUuid: "0843e7b3-9ad0-4193-9f23-eef5c86bbabd" },
    ],
  },
  {
    name: "СпособыУстановкиВремениНапоминания",
    label: "Способы установки времени напоминания",
    sourceUuid: "1b27eb77-d535-43a5-8ae1-fa2fec15d92c",
    values: [
      { name: "ВУказанноеВремя", label: "В указанное время", sourceUuid: "7743fe24-b941-4dad-bc76-05fb6b26b1d7" },
      { name: "ОтносительноТекущегоВремени", label: "Относительно текущего времени", sourceUuid: "5bf2da0d-f318-4036-9234-8a3a6eca88b2" },
      { name: "ОтносительноВремениПредмета", label: "Относительно времени предмета", sourceUuid: "288525fc-d3fa-4c8e-a1d7-d2d1ef4cd0ef" },
      { name: "Периодически", label: "Периодически", sourceUuid: "c3634571-6fe5-45ab-9362-161305eef661" },
    ],
  },
  {
    name: "СтатусыЗадания",
    label: "Статусы задания",
    sourceUuid: "ff6a4cd6-4938-49d7-951c-0bc77d79b6fb",
    values: [
      { name: "Новый", label: "Новый", sourceUuid: "a97592f8-2dca-4f82-bc6e-a6f008dd6fec" },
      { name: "ВРаботе", label: "В работе", sourceUuid: "498760fe-b21b-46b0-91d5-b46a1a2b119d" },
      { name: "Выполнен", label: "Выполнен", sourceUuid: "984547ca-5ab8-44f6-9adb-f47a9130dfe5" },
      { name: "Просрочен", label: "Просрочен", sourceUuid: "3dc88a25-4f9b-4384-a159-82850393cd43" },
      { name: "Удален", label: "Удален", sourceUuid: "203fd06c-2b8b-44c3-84fb-8fba2912e952" },
      { name: "Возвращен", label: "Возвращен", sourceUuid: "7e52ee73-ea48-4efa-acb4-c30a1df05048" },
    ],
  },
  {
    name: "СтатусыЗадач",
    label: "Статусы задач",
    sourceUuid: "08998a56-4454-4c80-a865-4703ba70eff9",
    values: [
      { name: "Черновик", label: "Черновик", sourceUuid: "d5898e25-ea2f-44e4-aa31-a98ec6347273" },
      { name: "ПостановкаЗадачи", label: "Постановка задачи", sourceUuid: "c9a75f88-f5bd-4047-976f-28dc7d230609" },
      { name: "ТребуютсяУточнения", label: "Требуются уточнения", sourceUuid: "dac1fcfd-0f75-43f4-a767-f61e9a29c4be" },
      { name: "ВРаботе", label: "В работе", sourceUuid: "d169ed83-d2b6-4ef5-a554-0c519aafd752" },
      { name: "Тестирование", label: "Тестирование", sourceUuid: "2d54ee48-e7f3-40b0-bb01-f46e52476fd2" },
      { name: "Выполняется", label: "Выполняется", sourceUuid: "c3460f26-5661-4dfd-b21c-cfabde36434d" },
      { name: "Проверена", label: "Проверена", sourceUuid: "1510c577-0d60-450e-8db8-a06664c3f246" },
      { name: "УКлиента", label: "У клиента", sourceUuid: "68f5e986-5320-4957-b88b-d4398fa4dbba" },
      { name: "ОдобреннаНаТесте", label: "Одобрена на тесте", sourceUuid: "d276228d-c8c5-450b-8e19-e54fc7d4ba7b" },
      { name: "Сделано", label: "Сделано", sourceUuid: "cad5212b-0265-49c8-8c20-55358f6b3f90" },
      { name: "Закрыто", label: "Закрыто", sourceUuid: "92cd3b26-562a-48fe-b1bf-71d0a7cbae71" },
      { name: "Аннулирована", label: "Аннулирована", sourceUuid: "cdf317fa-2f5d-4719-a4e5-f9669b9bdbf3" },
    ],
  },
  {
    name: "СтатусыИнцидента",
    label: "Новые статусы RFC",
    sourceUuid: "27abf02c-9efc-4496-bd11-d85eeacb33b9",
    values: [
      { name: "ВПостановке", label: "Черновик", sourceUuid: "e1f309aa-7342-4f79-9862-583a3af2c1ae" },
      { name: "НаСогласованииМС", label: "На согласовании у МС", sourceUuid: "0060c76a-c8a6-4c42-8009-4a8f96010314" },
      { name: "НаОценке", label: "На оценке", sourceUuid: "3b3219d6-71ab-4c84-a596-f83a4bf5337d" },
      { name: "СогласованиеБюджета", label: "Согласование бюджета", sourceUuid: "34d467bb-ad17-4b0e-810f-19881c709d0e" },
      { name: "ВРаботе", label: "Исполнение", sourceUuid: "7bedb0fd-09c1-47cc-94c6-082c81a82df0" },
      { name: "ОжидаетРелиз", label: "Ожидает релиз", sourceUuid: "be0dcc20-fcdc-4aa9-925e-cb9a477161a0" },
      { name: "Сделан", label: "Ожидается оплата", sourceUuid: "db4494b2-5006-4313-b776-5a9f15b8548c" },
      { name: "Закрыт", label: "Закрыт", sourceUuid: "7f09b29a-4e0f-4d96-b084-4146de0a737f" },
      { name: "Аннулирован", label: "Отклонен", sourceUuid: "3947af3d-08f7-44a9-851c-69b24a3dbad9" },
      { name: "Отложен", label: "Отложен", sourceUuid: "c3eb613f-551f-4018-afa8-e36ce07e62b2" },
    ],
  },
  {
    name: "СтатусыПроблемы",
    label: "Статусы проблемы",
    sourceUuid: "40f6b76c-677e-47f4-b284-8c9648fbdc89",
    values: [
      { name: "Формализация", label: "Формализация", sourceUuid: "2b0808ca-b29d-4c02-9e33-4149ba47ed09" },
      { name: "ОжиданиеРешения", label: "Ожидание решения", sourceUuid: "1dca2118-df0a-407e-bdfd-50eb9f63fa88" },
      { name: "Устраняется", label: "Устраняется", sourceUuid: "cec2d6a2-d153-4cc4-b0f3-b0bbcb3e0c5f" },
      { name: "Решена", label: "Решена", sourceUuid: "546d2fbf-f281-4a05-a987-de6237566f30" },
    ],
  },
  {
    name: "СтатусыПроекта",
    label: "Статусы проекта",
    sourceUuid: "263adcae-5398-4d63-b32b-809325ec9795",
    values: [
      { name: "Новый", label: "Первый контакт", sourceUuid: "36844e90-3a86-4b2e-8485-70fb9864f48d" },
      { name: "Презентация", label: "Презентация", sourceUuid: "e7dd516a-9c1a-4d2c-8cba-6ce1ec49d4cc" },
      { name: "ВРаботе", label: "В работе", sourceUuid: "700804ac-05fa-4e47-9fc9-3463fc28af28" },
      { name: "ЖдемОплату", label: "Ждем оплату", sourceUuid: "411ed16d-52e2-4a6d-8f97-76adbeacfcea" },
      { name: "Сдан", label: "Сдан", sourceUuid: "726efa29-d60f-4605-a31e-45d6c2cc4841" },
      { name: "Закрыт", label: "Закрыт", sourceUuid: "15c2f868-5f8b-42c2-9a73-b10412c71778" },
      { name: "Расторгнут", label: "Расторгнут", sourceUuid: "99ffbd00-78bc-4c2c-a970-1da462245b25" },
    ],
  },
  {
    name: "СтатусыРасчетов",
    label: "Статусы расчетов",
    sourceUuid: "ab796b2f-85fb-4a05-bfc3-741b96d4bbee",
    values: [
      { name: "Черновик", label: "Черновик", sourceUuid: "7ae1ae6b-b8e4-48dd-b571-c00ed26faba8" },
      { name: "Согласование", label: "Согласование", sourceUuid: "26db6ad1-68fb-42c7-8fd5-6732ba899365" },
      { name: "Согласован", label: "Согласован", sourceUuid: "66fb230d-1c73-4595-9d41-6881ddbdc50a" },
      { name: "ВыставленСчет", label: "Выставлен счет", sourceUuid: "517f5a4d-e1ba-489b-8031-8d8007b84afa" },
      { name: "Оплачен", label: "Оплачен", sourceUuid: "f44f0a08-2e5b-4813-a69a-5589f8234b3d" },
      { name: "НеОплачен", label: "Не оплачен", sourceUuid: "25b7c9bf-7231-472a-836f-7c1e6fe2ca4a" },
    ],
  },
  {
    name: "СтатусыРасчетовСотр",
    label: "Статусы расчетов сотр",
    sourceUuid: "1b184e0c-b28e-4fb3-b31e-e3057e550e1d",
    values: [
      { name: "НаПроверке", label: "На проверке", sourceUuid: "9a8dd758-2474-4b1c-8b69-206c0488b8cf" },
      { name: "Согласование", label: "Согласование", sourceUuid: "da4d4205-2643-4e6a-b003-d22dc0295b89" },
      { name: "Согласован", label: "Согласован", sourceUuid: "4941a1df-f353-4845-b125-ba05910a8c3b" },
      { name: "ДеньгиПереведены", label: "Деньги переведены", sourceUuid: "07ae39ec-b338-4dcf-a063-cbd2b91ba8d5" },
      { name: "ОплатаПодтверждена", label: "Оплата подтверждена", sourceUuid: "22aa68d5-0df7-434d-9c5f-6f0b8286b5bc" },
    ],
  },
  {
    name: "СтатусыРелизов",
    label: "Статусы релизов",
    sourceUuid: "5f98da16-9506-4f0d-ac42-2c99f071e4b0",
    values: [
      { name: "Планируется", label: "Планируется", sourceUuid: "6d86487f-5410-42ee-a9db-0afdef340cee" },
      { name: "Аналитика", label: "Аналитика", sourceUuid: "26aea95b-a12e-4128-8db6-493eb0b48377" },
      { name: "ВРаботе", label: "В работе", sourceUuid: "cb16eec4-df6a-4279-861e-c12d4e7fb157" },
      { name: "ВИнтегральномТестировании", label: "В интегральном тестировании", sourceUuid: "27f8fc93-8009-4bf0-a799-c21bf20c9329" },
      { name: "НаРабочей", label: "На рабочей", sourceUuid: "e0d9fd8f-99fe-4306-a234-f18c98529dab" },
    ],
  },
  {
    name: "ТипыДоговора",
    label: "Типы договора",
    sourceUuid: "992b22ec-93d7-4751-9476-497b230b55eb",
    values: [
      { name: "Разработка1С", label: "Разработка 1С", sourceUuid: "6bf113ee-9ef6-45b3-92aa-70bb07447509" },
      { name: "РазработкаСайта", label: "Разработка сайта", sourceUuid: "58e05662-a90a-414b-912e-e175e3993bb6" },
      { name: "ПродвижениеSEO", label: "Продвижение SEO", sourceUuid: "b41fe865-7083-4ccd-9257-eab62daf04fe" },
      { name: "Консультация", label: "Консультация", sourceUuid: "17883c73-6cf4-49d1-b20e-8b574975339f" },
      { name: "Дизайн", label: "Дизайн", sourceUuid: "1c356a13-ce13-44c6-9daa-b839ba6d204b" },
      { name: "Прочее", label: "Прочее", sourceUuid: "a15f0d1b-8993-4693-8a6d-f6173500b3b8" },
      { name: "Техподдержка", label: "Техподдержка", sourceUuid: "ad01e22a-ced2-42f0-8b6c-ee04367c50f0" },
    ],
  },
  {
    name: "ТипыЗадач",
    label: "Типы задач",
    sourceUuid: "20a23556-b84f-4112-b52d-bc8d1d736421",
    values: [
      { name: "Разработка", label: "Разработка", sourceUuid: "6826f682-1a49-43f5-bf44-8e3e2cc4f5f5" },
      { name: "Баг", label: "Инцидент", sourceUuid: "bfcc7cea-f7f6-4747-9cba-39370071e929" },
      { name: "Администрирование", label: "Администрирование", sourceUuid: "1eb2a116-9f85-4ec0-bfde-9ce8f834bcfd" },
      { name: "Консультация", label: "Консультация", sourceUuid: "0a686409-c7c6-4eea-9c88-211fc44e53eb" },
      { name: "Аналитика", label: "Аналитика", sourceUuid: "c4f8175b-e137-475d-8cbe-d6a6d42165e7" },
      { name: "СистемноеАдминистрирование", label: "Системное администрирование", sourceUuid: "0e616d0e-8bc5-4f8d-b9cf-3e7e734799de" },
      { name: "Встреча", label: "Встреча", sourceUuid: "58cfd65d-189c-4514-be07-8747cde3ca68" },
      { name: "Интервью", label: "Интервью", sourceUuid: "d826ec10-1ec5-403b-b00b-9fe454cae7a3" },
      { name: "Другое", label: "Другое", sourceUuid: "651a9a41-5077-445e-b7e9-2d89db0720a0" },
    ],
  },
  {
    name: "ТипыКонсультаций",
    label: "Типы консультаций",
    sourceUuid: "b0796ef9-ce64-4165-bc0f-15108aa48683",
    values: [
      { name: "Звонок", label: "Звонок", sourceUuid: "9d215cf7-6859-4170-b8b1-d6ad7c328069" },
      { name: "Письмо", label: "Письмо", sourceUuid: "53b2fbad-a1e9-40ac-a416-81a46a643b1e" },
      { name: "Мессенджер", label: "Мессенджер", sourceUuid: "aa38554f-f430-42f7-a07b-22d7b6a0ec22" },
    ],
  },
  {
    name: "ТипыКонтактнойИнформации",
    label: "Типы контактной информации",
    sourceUuid: "8d080f3c-06ed-48bf-9709-eea73d676741",
    values: [
      { name: "Адрес", label: "Адрес", sourceUuid: "57b31a5d-9fdc-43d2-ae81-67157822c4b6" },
      { name: "Телефон", label: "Телефон", sourceUuid: "d4e2da66-9a70-459f-a873-cb4ad71d17b2" },
      { name: "АдресЭлектроннойПочты", label: "Адрес электронной почты", sourceUuid: "a84a91d2-d326-4bf4-82e6-d573ee35d090" },
      { name: "ВебСтраница", label: "Веб страница", sourceUuid: "39cbda23-db3f-4ddd-8981-8540247406db" },
      { name: "Факс", label: "Факс", sourceUuid: "c8a18d99-62ff-45a4-acb5-48e3310c1b53" },
      { name: "Другое", label: "Другое", sourceUuid: "a6eb0cb1-80f0-4390-80ff-7af53f8e63c3" },
    ],
  },
  {
    name: "ТипыЛистовУчета",
    label: "Типы листов учета",
    sourceUuid: "abe05956-86f7-44eb-bb4f-7406a6a37884",
    values: [
      { name: "Первичка", label: "Первичка", sourceUuid: "4cf6b8fb-a9a3-4275-9326-bec9a69758f7" },
      { name: "Коррекционный", label: "Коррекционный", sourceUuid: "886c0d9c-f88a-4fb9-903d-eb8f6035ec8d" },
      { name: "ДляАкта", label: "Для акта", sourceUuid: "2aa33483-3bb1-4b91-b6cb-f3cea7502146" },
    ],
  },
  {
    name: "ТипыПрикрепленныхФайлов",
    label: "Типы прикрепленных файлов",
    sourceUuid: "dcfc5a6e-a26b-4c0f-9ecd-b68ed3af6427",
    values: [
      { name: "ФайлСообщения", label: "Файл сообщения", sourceUuid: "5c472401-41de-4e77-a648-7eb3cbd8f193" },
      { name: "ФайлКартинкиСообщения", label: "Файл картинки сообщения", sourceUuid: "08b6076c-b744-4a7d-bd84-c41a5534ab54" },
      { name: "ДругойФайл", label: "Другой файл", sourceUuid: "0edd58cd-eebc-48ed-9105-4458afed6799" },
      { name: "ФайлРазговора", label: "Файл разговора", sourceUuid: "3d233dab-889b-4311-8964-8d26414abe23" },
    ],
  },
  {
    name: "ТипыУчастияВЗадаче",
    label: "Типы участия в задаче",
    sourceUuid: "f448c2bd-39c0-4a1d-9e07-f87a981aef24",
    values: [
      { name: "Ответственный", label: "Ответственный", sourceUuid: "6ce9f1f5-de21-44f4-a076-ff32114ab570" },
      { name: "Исполнитель", label: "Исполнитель", sourceUuid: "5400dc95-d1ae-40ba-ab1d-a9747ea9dda8" },
      { name: "Автор", label: "Автор", sourceUuid: "3c4825d7-a07d-42ea-bf17-d19ea3258424" },
      { name: "Куратор", label: "Куратор", sourceUuid: "71fc55eb-de0d-4e4f-b36f-7920f89666a4" },
    ],
  },
  {
    name: "ЦветаЗаметок",
    label: "Цвета заметок",
    sourceUuid: "3734619b-7059-4547-8b97-0b3393389d4d",
    values: [
      { name: "Красный", label: "Красный", sourceUuid: "a30bf95f-aabd-4da0-8287-61e08f9362fb" },
      { name: "Оранжевый", label: "Оранжевый", sourceUuid: "f5a7df18-2ddb-4053-9aeb-57fc37ae557e" },
      { name: "Желтый", label: "Желтый", sourceUuid: "4078867c-2972-47f9-bebd-935a6f1cc667" },
      { name: "Зеленый", label: "Зеленый", sourceUuid: "8502fe39-c241-4be5-a313-fd887bbbdfa1" },
      { name: "Голубой", label: "Голубой", sourceUuid: "67a71201-13e5-42a3-902f-fb3a59710dfb" },
      { name: "Синий", label: "Синий", sourceUuid: "3a79a951-a997-4596-ab62-ba376d67725d" },
      { name: "Фиолетовый", label: "Фиолетовый", sourceUuid: "dd4fe688-c113-4ac5-8114-b89cf1b0eb55" },
    ],
  },
  {
    name: "ТипыПребывания",
    label: "Типы пребывания",
    sourceUuid: "460ce2cb-9f26-4de1-a681-0f4f96e4a7ef",
    values: [
      { name: "Спам", label: "Спам", sourceUuid: "d59a810e-2291-40e6-8d59-477f5ccf996f" },
      { name: "Вход", label: "Вход", sourceUuid: "39a3b969-59ba-45c5-8eb2-504da0f90b78" },
      { name: "Выход", label: "Выход", sourceUuid: "aac2b0bb-9f26-45e3-977e-fa73c890554a" },
    ],
  },
  {
    name: "СпособыХраненияФайлов",
    label: "Способы хранения файлов",
    sourceUuid: "c4190ef6-879c-4546-adb9-6ce13a9a2231",
    values: [
      { name: "НаДиске", label: "На диске", sourceUuid: "dff044a9-8543-465d-a8e6-b8faec1eda3e" },
      { name: "ВБазе", label: "В базе", sourceUuid: "86e5f198-c559-4848-a083-cad67adaaf86" },
    ],
  },
  {
    name: "ВладельцыСервера",
    label: "Владельцы сервера",
    sourceUuid: "3c3f4140-7b01-4403-951f-d28dae66fe65",
    values: [
      { name: "Наш", label: "Наш", sourceUuid: "f9f9b0e3-3aaa-4f07-b1a1-f2b101be5bf4" },
      { name: "Клиентский", label: "Клиентский", sourceUuid: "0ed43ec7-ccd8-4281-8468-e2e18ba5ceb0" },
      { name: "Виртуалка", label: "Виртуалка", sourceUuid: "f7c3d045-a6e4-46c9-b957-73679d8cfb04" },
    ],
  },
  {
    name: "СтатусыЗаявленияНаОтпуск",
    label: "Статусы заявления на отпуск",
    sourceUuid: "3ffa4a43-b321-462a-b387-5092c7b98ffe",
    values: [
      { name: "Черновик", label: "Черновик", sourceUuid: "8d81b566-c03d-4032-9246-24bbaf1794c9" },
      { name: "Согласование", label: "Согласование", sourceUuid: "a7c42abc-6796-42ff-9b6a-200071c97c0c" },
      { name: "Согласован", label: "Согласован", sourceUuid: "28e54162-7c55-4046-a2fb-744bf7136bd9" },
      { name: "Отклонен", label: "Отклонен", sourceUuid: "21b8818c-7202-456e-844f-ff18e6d4595b" },
      { name: "Отозван", label: "Отозван", sourceUuid: "d2bd34f2-3951-45c7-a2a5-7e4d702dadd6" },
    ],
  },
  {
    name: "ВидыДнейПроизводственногоКалендаря",
    label: "Виды дней производственного календаря",
    sourceUuid: "dfbb73b2-1c16-4ed8-b0f7-153e463e861b",
    values: [
      { name: "Рабочий", label: "Рабочий", sourceUuid: "a25d94e2-426e-4ee0-b81e-6061c7db4795" },
      { name: "Суббота", label: "Суббота", sourceUuid: "48e30bc8-fe3d-49e7-b9be-974a8a663f6f" },
      { name: "Воскресенье", label: "Воскресенье", sourceUuid: "4fef2c4d-1469-4940-ba6a-2bc02eab85e1" },
      { name: "Предпраздничный", label: "Предпраздничный", sourceUuid: "050f6601-1d6e-46e3-b94d-c863ad90e022" },
      { name: "Праздник", label: "Праздник", sourceUuid: "5cdf92f5-5311-4795-9b1e-119db43a1b37" },
      { name: "Нерабочий", label: "Нерабочий", sourceUuid: "5456cacd-2fe6-4bbb-898f-f3b9382f78a3" },
    ],
  },
  {
    name: "Telegram_ТипыКоманд",
    label: "Telegram типы команд",
    sourceUuid: "39951d30-ff7f-4928-b0b0-6d6c2c8c63b1",
    values: [
      { name: "Сообщение", label: "Сообщение", sourceUuid: "7e7c133d-b3b9-4ec3-9ff9-d19fd8f66c8d" },
      { name: "Согласование", label: "Согласование", sourceUuid: "d2b5e041-81a7-4528-947b-b3cd22a08642" },
      { name: "Файл", label: "Файл", sourceUuid: "ddfc77f0-275f-484a-838f-f09c431adef6" },
    ],
  },
  {
    name: "Telegram_ВидСообщения",
    label: "Telegram Вид сообщения",
    sourceUuid: "e0c65d9d-6b80-41e4-9cd5-3ed97cde3c09",
    values: [
      { name: "Входящее", label: "Входящее", sourceUuid: "907ecfca-a2ff-4076-bd8f-e2fa046e18e4" },
      { name: "Исходящее", label: "Исходящее", sourceUuid: "31c8c76c-bf69-455f-9808-94a380ea1ed4" },
    ],
  },
  {
    name: "СрокиХраненияЖурналовРегистрации",
    label: "Сроки хранения журналов регистрации",
    sourceUuid: "d0687f70-32b8-494c-ae6f-21e8640fefb0",
    values: [
      { name: "Месяц", label: "1 месяц", sourceUuid: "52af104b-2c6a-4154-b18c-155aca779549" },
      { name: "Квартал", label: "3 месяца", sourceUuid: "81df4ff2-feff-4d5e-b50b-b699dd78d8f8" },
      { name: "Полугодие", label: "6 месяцев", sourceUuid: "a6271281-2445-4e98-b2e4-424e7f4675b5" },
      { name: "Год", label: "12 месяцев", sourceUuid: "4721b164-d0d9-4087-9347-490e549cda3b" },
      { name: "НеТребуется", label: "Не требуется", sourceUuid: "093d9206-f2b2-4cda-aaa9-5f66f56f5f01" },
      { name: "ЖурналОтключен", label: "Журнал отключен", sourceUuid: "6e32a755-1a3b-4f94-97bb-9a06731f0b03" },
    ],
  },
  {
    name: "Периодичность",
    label: "Периодичность",
    sourceUuid: "a5799d5c-a467-4ef0-94b2-4f6ad67b0cce",
    values: [
      { name: "День", label: "День", sourceUuid: "0ed8d1a2-d16f-4d2c-ab9f-c59a6e53a038" },
      { name: "Неделя", label: "Неделя", sourceUuid: "ea73eeb3-b3e2-4bca-9342-67306ffc3fc5" },
      { name: "Декада", label: "Декада", sourceUuid: "6d10baae-63c2-4698-a832-1345174216c9" },
      { name: "Месяц", label: "Месяц", sourceUuid: "ff395557-ff08-414e-a6b0-460d62004786" },
      { name: "Квартал", label: "Квартал", sourceUuid: "ffb44d0c-d560-4c79-b672-168e88eac1bf" },
      { name: "Полугодие", label: "Полугодие", sourceUuid: "6b45e338-ce70-4991-86f8-d6d00a076aaa" },
      { name: "Год", label: "Год", sourceUuid: "d2174dce-c397-4478-8a51-6c7be9df1f3e" },
    ],
  },
  {
    name: "ВидыЯвокНаРабочемМесте",
    label: "Виды явок на рабочем месте",
    sourceUuid: "136a52fb-d7e1-4fad-bc28-ac22571522ad",
    values: [
      { name: "Отпуск", label: "Отпуск", sourceUuid: "a42f5f1b-7608-404f-ab33-a82bda44b7fe" },
      { name: "Удаленно", label: "Удаленно", sourceUuid: "b44b8a13-41a1-4c19-a66e-9be8b2f5d5e1" },
      { name: "Больничный", label: "Больничный", sourceUuid: "77f25ca0-956c-4b6b-aa6c-03976b9da1f8" },
      { name: "Выезд", label: "Выезд", sourceUuid: "fed05bc4-4f0b-4981-ad49-6bb4ddfd4562" },
      { name: "Отгул", label: "Отгул", sourceUuid: "e073ffbd-d833-4be9-b72d-ad9a7312fcce" },
    ],
  },
  {
    name: "СпособыВыводаОтчета",
    label: "Способы вывода отчета",
    sourceUuid: "0e7f7771-83dd-4503-989c-5e3ad3adb323",
    values: [
      { name: "ПоВертикали", label: "По вертикали", sourceUuid: "5b4f032c-b1fa-4c90-b534-548a4a36aa03" },
      { name: "ПоГоризонтали", label: "По горизонтали", sourceUuid: "cde97d3c-481c-4c64-8580-6da24381c351" },
    ],
  },
  {
    name: "ВидыПротоколовВстречи",
    label: "Виды протоколов встречи",
    sourceUuid: "07649600-b771-4561-ab61-2e7a2b89f3d8",
    values: [
      { name: "Интервью", label: "Интервью", sourceUuid: "50f83fd7-c67f-49fb-ae3d-c463b320e62b" },
      { name: "Совещание", label: "Совещание", sourceUuid: "36b79840-b419-4d9c-96d1-0e29a593d662" },
    ],
  },
  {
    name: "ВидыВстреч",
    label: "Виды встреч",
    sourceUuid: "fda3141d-e819-4fe4-8ad5-b6fee5ffbd2f",
    values: [
      { name: "Очная", label: "Очная", sourceUuid: "f00d55ba-79f3-4038-a672-eb1296bf5fb7" },
      { name: "Онлайн", label: "Онлайн", sourceUuid: "26dbb916-3eb7-485f-be94-f2ebfb9186f5" },
    ],
  },
  {
    name: "ВидыОтпусков",
    label: "Виды отпусков",
    sourceUuid: "3848311f-34b0-401f-8b9c-4ae055dfdf9a",
    values: [
      { name: "Оплачиваемый", label: "Оплачиваемый", sourceUuid: "d69162b8-7d8f-44fd-8beb-639294a4ce05" },
      { name: "Неоплачиваемый", label: "Неоплачиваемый", sourceUuid: "668625ea-d92f-4aec-bf6a-fc618657804e" },
    ],
  },
];
