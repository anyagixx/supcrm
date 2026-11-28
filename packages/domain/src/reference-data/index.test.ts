import { describe, expect, test } from 'bun:test';

import {
  CANONICAL_ENUM_COUNT,
  CANONICAL_ENUM_VALUE_COUNT,
  CUSTOM_PROPERTY_TYPES,
  CUSTOM_PROPERTY_VALIDATE_MARKER,
  ENUM_VALIDATE_MARKER,
  PREDEFINED_RESOLVE_MARKER,
  REFERENCE_DATA_ERROR_CODES,
  ReferenceDataError,
  createCustomPropertyService,
  createEnumCatalog,
  createHierarchicalDictionaryService,
  createInMemoryPredefinedValueRepository,
  createPredefinedValueRegistry,
  createReferenceCatalogService,
  createStatusDictionaryService,
} from './index';
import type {
  CustomPropertyType,
  EnumCatalog,
  EnumDefinition,
  EnumValueDefinition,
  ReferenceDataErrorCode,
  ReferenceDataLogger,
  StatusDictionaryKind,
} from './index';
import { SUP_ENUM_DUMP_FIXTURE } from './enum-dump.fixture';

const FIXED_NOW = new Date('2026-11-28T09:00:00.000Z');

function createFixedClock(): { now(): Date } {
  return { now: (): Date => new Date(FIXED_NOW) };
}

function createCapturingLogger(messages: string[]): ReferenceDataLogger {
  return {
    info: (message: string): void => {
      messages.push(message);
    },
    warn: (message: string): void => {
      messages.push(message);
    },
  };
}

async function captureError(action: () => unknown): Promise<ReferenceDataError> {
  try {
    await action();
  } catch (error) {
    if (error instanceof ReferenceDataError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected action to throw a ReferenceDataError.');
}

function expectErrorCode(error: ReferenceDataError, code: ReferenceDataErrorCode): void {
  expect(error).toBeInstanceOf(ReferenceDataError);
  expect(error.code).toBe(code);
}

function catalogueAsFixture(catalog: EnumCatalog): readonly unknown[] {
  return catalog.list().map((definition) => ({
    name: definition.name,
    label: definition.label,
    sourceUuid: definition.sourceUuid,
    values: definition.values.map((value) => ({
      name: value.name,
      label: value.label,
      sourceUuid: value.sourceUuid,
    })),
  }));
}

/**
 * Test-only catalogue facade that can hide one enum at runtime, simulating a source target that
 * disappeared after a preset was registered (the real catalogue itself is immutable).
 */
function createRemovableEnumCatalog(base: EnumCatalog): {
  catalog: EnumCatalog;
  removeEnum(name: string): void;
} {
  const removed = new Set<string>();
  const assertPresent = (name: string): void => {
    if (removed.has(name)) {
      throw new ReferenceDataError('UNKNOWN_ENUM', 'Unknown SUP enum name.', { field: 'enumName' });
    }
  };

  return {
    catalog: {
      count: base.count,
      list: (): readonly EnumDefinition[] =>
        base.list().filter((definition) => !removed.has(definition.name)),
      has: (name: string): boolean => !removed.has(name) && base.has(name),
      get: (name: string): EnumDefinition => {
        assertPresent(name);
        return base.get(name);
      },
      valuesOf: (name: string): readonly EnumValueDefinition[] => {
        assertPresent(name);
        return base.valuesOf(name);
      },
      getValue: (enumName: string, valueRef: string): EnumValueDefinition => {
        assertPresent(enumName);
        return base.getValue(enumName, valueRef);
      },
      getValueById: (valueId: string): EnumValueDefinition => base.getValueById(valueId),
      getBySourceUuid: (sourceUuid: string): EnumDefinition => base.getBySourceUuid(sourceUuid),
      getValueBySourceUuid: (sourceUuid: string): EnumValueDefinition =>
        base.getValueBySourceUuid(sourceUuid),
    },
    removeEnum: (name: string): void => {
      removed.add(name);
    },
  };
}

describe('M-014 canonical enum catalogue', () => {
  test('contains exactly the 38 dump enums and 174 ordered values', () => {
    const catalog = createEnumCatalog();

    expect(CANONICAL_ENUM_COUNT).toBe(38);
    expect(CANONICAL_ENUM_VALUE_COUNT).toBe(174);
    expect(SUP_ENUM_DUMP_FIXTURE).toHaveLength(CANONICAL_ENUM_COUNT);
    expect(
      SUP_ENUM_DUMP_FIXTURE.reduce((total, definition) => total + definition.values.length, 0),
    ).toBe(CANONICAL_ENUM_VALUE_COUNT);
    expect(catalog.count).toBe(38);
    expect(catalog.list()).toHaveLength(38);
    expect(catalog.list().reduce((total, definition) => total + definition.values.length, 0)).toBe(
      CANONICAL_ENUM_VALUE_COUNT,
    );
    expect(new Set(catalog.list().map((definition) => definition.name)).size).toBe(38);
    expect(new Set(catalog.list().map((definition) => definition.sourceUuid)).size).toBe(38);
    expect(new Set(catalog.list().flatMap((definition) => definition.values.map((value) => value.id))).size).toBe(
      174,
    );
    expect(
      new Set(catalog.list().flatMap((definition) => definition.values.map((value) => value.sourceUuid))).size,
    ).toBe(174);
  });

  test('matches the dump-derived fixture exactly: names, labels, order and UUIDs', () => {
    const catalog = createEnumCatalog();

    expect(catalogueAsFixture(catalog)).toEqual(SUP_ENUM_DUMP_FIXTURE);
    SUP_ENUM_DUMP_FIXTURE.forEach((fixtureEnum, enumIndex) => {
      const definition = catalog.list()[enumIndex];
      expect(definition).toBeDefined();
      if (definition === undefined) {
        throw new Error('Missing enum at fixture index.');
      }
      expect(definition.ordinal).toBe(enumIndex);
      expect(definition.id).toBe(fixtureEnum.name);
      fixtureEnum.values.forEach((fixtureValue, valueIndex) => {
        const value = definition.values[valueIndex];
        expect(value).toBeDefined();
        if (value === undefined) {
          throw new Error('Missing enum value at fixture index.');
        }
        expect(value.ordinal).toBe(valueIndex);
        expect(value.enumName).toBe(fixtureEnum.name);
        expect(value.id).toBe(`${fixtureEnum.name}.${fixtureValue.name}`);
      });
    });
  });

  test('preserves Russian source labels and never invents text', () => {
    const catalog = createEnumCatalog();

    for (const definition of catalog.list()) {
      expect(definition.label.trim().length).toBeGreaterThan(0);
      for (const value of definition.values) {
        expect(value.label.trim().length).toBeGreaterThan(0);
      }
    }

    expect(catalog.get('ПриоритетыЗадач').label).toBe('Приоритеты задач');
    expect(catalog.get('ПриоритетыЗадач').values.map((value) => value.label)).toEqual(['1', '2', '3', '4']);
    expect(catalog.get('СтатусыИнцидента').label).toBe('Новые статусы RFC');
    expect(catalog.getValue('ТипыЗадач', 'Баг').label).toBe('Инцидент');
    expect(catalog.getValue('СтатусыЗадач', 'ОдобреннаНаТесте').label).toBe('Одобрена на тесте');
    expect(catalog.getValue('СтатусыПроекта', 'Новый').label).toBe('Первый контакт');
    expect(catalog.getValue('СрокиХраненияЖурналовРегистрации', 'Месяц').label).toBe('1 месяц');
    expect(catalog.getValue('ТипыЗадач', 'Разработка').sourceUuid).toBe(
      '6826f682-1a49-43f5-bf44-8e3e2cc4f5f5',
    );
  });

  test('resolves strictly by enum name, value id/name and source UUID', () => {
    const catalog = createEnumCatalog();
    const tasks = catalog.get('ТипыЗадач');
    const byName = catalog.getValue('ТипыЗадач', 'Разработка');
    const byId = catalog.getValueById('ТипыЗадач.Разработка');

    expect(catalog.has('ТипыЗадач')).toBe(true);
    expect(catalog.valuesOf('ТипыЗадач')).toBe(tasks.values);
    expect(byName).toBe(byId);
    expect(byId.label).toBe('Разработка');
    expect(catalog.getBySourceUuid(tasks.sourceUuid)).toBe(tasks);
    expect(catalog.getValueBySourceUuid(byId.sourceUuid)).toBe(byId);
    expect(catalog.list()).toBe(catalog.list());
  });

  test('fails closed for unknown enums, values, ids and UUIDs', async () => {
    const catalog = createEnumCatalog();

    expectErrorCode(await captureError(() => catalog.get('НетТакогоEnum')), 'UNKNOWN_ENUM');
    expectErrorCode(
      await captureError(() => catalog.getValue('ТипыЗадач', 'НетТакогоЗначения')),
      'UNKNOWN_ENUM_VALUE',
    );
    expectErrorCode(await captureError(() => catalog.getValue('ТипыЗадач', 'Новый')), 'UNKNOWN_ENUM_VALUE');
    expectErrorCode(
      await captureError(() => catalog.getValueById('НетТакогоEnum.Разработка')),
      'UNKNOWN_ENUM_VALUE',
    );
    expectErrorCode(
      await captureError(() => catalog.getBySourceUuid('00000000-0000-0000-0000-000000000000')),
      'UNKNOWN_ENUM',
    );
    expectErrorCode(
      await captureError(() => catalog.getValueBySourceUuid('00000000-0000-0000-0000-000000000000')),
      'UNKNOWN_ENUM_VALUE',
    );
    expect(catalog.has('НетТакогоEnum')).toBe(false);
  });

  test('rejects foreign and cross-enum value ids instead of resolving them', async () => {
    const catalog = createEnumCatalog();
    const taskDraft = catalog.getValue('СтатусыЗадач', 'Черновик');
    const taskDevelopment = catalog.getValue('ТипыЗадач', 'Разработка');

    expect(taskDraft.id).toBe('СтатусыЗадач.Черновик');
    expect(taskDevelopment.id).toBe('ТипыЗадач.Разработка');
    expectErrorCode(
      await captureError(() => catalog.getValue('ТипыЗадач', taskDraft.id)),
      'UNKNOWN_ENUM_VALUE',
    );
    expectErrorCode(
      await captureError(() => catalog.getValue('СтатусыЗадач', taskDevelopment.id)),
      'UNKNOWN_ENUM_VALUE',
    );
    expectErrorCode(
      await captureError(() => catalog.getValue('ПриоритетыЗадач', 'ТипыЗадач.Разработка')),
      'UNKNOWN_ENUM_VALUE',
    );

    expect(catalog.getValue('СтатусыЗадач', taskDraft.id)).toBe(taskDraft);
    expect(catalog.getValue('ТипыЗадач', taskDevelopment.id)).toBe(taskDevelopment);
  });

  test('freezes catalogue structures against mutation', () => {
    const catalog = createEnumCatalog();
    const definitions = catalog.list();
    const first: EnumDefinition | undefined = definitions[0];

    expect(Object.isFrozen(definitions)).toBe(true);
    expect(first).toBeDefined();
    if (first === undefined) {
      throw new Error('Catalogue must not be empty.');
    }
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.values)).toBe(true);
    expect(() => {
      (definitions as EnumDefinition[]).push(first);
    }).toThrow();
    expect(() => {
      (first as { label: string }).label = 'Изменено';
    }).toThrow();
    expect(() => {
      const value: EnumValueDefinition | undefined = first.values[0];
      if (value === undefined) {
        throw new Error('Enum must not be empty.');
      }
      (first.values as EnumValueDefinition[]).push(value);
    }).toThrow();
  });
});

describe('M-014 runtime-immutable exports', () => {
  test('freezes error codes and custom property types against consumer injection', async () => {
    expect(Object.isFrozen(REFERENCE_DATA_ERROR_CODES)).toBe(true);
    expect(Object.isFrozen(CUSTOM_PROPERTY_TYPES)).toBe(true);
    expect(REFERENCE_DATA_ERROR_CODES).toContain('REFERENCEDATA_INVALID_INPUT');
    expect(CUSTOM_PROPERTY_TYPES).toEqual(['string', 'number', 'boolean', 'date', 'enumRef']);

    expect(() => {
      (REFERENCE_DATA_ERROR_CODES as unknown as string[]).push('INJECTED_CODE');
    }).toThrow(TypeError);
    expect(() => {
      (CUSTOM_PROPERTY_TYPES as unknown as string[]).push('money');
    }).toThrow(TypeError);
    expect(() => {
      (REFERENCE_DATA_ERROR_CODES as unknown as string[]).pop();
    }).toThrow(TypeError);

    expect((REFERENCE_DATA_ERROR_CODES as readonly string[]).includes('INJECTED_CODE')).toBe(false);
    expect((CUSTOM_PROPERTY_TYPES as readonly string[]).includes('money')).toBe(false);
    expect(REFERENCE_DATA_ERROR_CODES).toHaveLength(22);
    expect(CUSTOM_PROPERTY_TYPES).toHaveLength(5);

    const { customProperties } = createReferenceCatalogService({ clock: createFixedClock() });
    expectErrorCode(
      await captureError(() =>
        customProperties.defineProperty({
          ownerKind: 'task',
          code: 'injected',
          label: 'Инъекция',
          type: 'money' as CustomPropertyType,
        }),
      ),
      'REFERENCEDATA_INVALID_INPUT',
    );
  });
});

describe('M-014 status dictionaries', () => {
  test('keeps task, RFC, project, release and calculation statuses distinct', () => {
    const catalog = createEnumCatalog();
    const statuses = createStatusDictionaryService(catalog);

    expect(statuses.listDictionaries().map((dictionary) => dictionary.kind)).toEqual([
      'task',
      'rfc',
      'project',
      'release',
      'calculation',
    ]);
    expect(statuses.listDictionaries().map((dictionary) => dictionary.enumName)).toEqual([
      'СтатусыЗадач',
      'СтатусыИнцидента',
      'СтатусыПроекта',
      'СтатусыРелизов',
      'СтатусыРасчетов',
    ]);
    expect(new Set(statuses.listDictionaries().map((dictionary) => dictionary.enumName)).size).toBe(5);

    for (const dictionary of statuses.listDictionaries()) {
      const source = catalog.get(dictionary.enumName);
      const resolved = statuses.listStatuses(dictionary.kind);
      expect(resolved.map((value) => value.id)).toEqual(source.values.map((value) => value.id));
      for (const value of resolved) {
        expect(statuses.resolveStatus(dictionary.kind, value.name)).toBe(value);
        expect(statuses.resolveStatus(dictionary.kind, value.id)).toBe(value);
        expect(statuses.isStatusOf(dictionary.kind, value.id)).toBe(true);
      }
    }
  });

  test('rejects a status identifier absent from its own source enum', async () => {
    const statuses = createStatusDictionaryService(createEnumCatalog());

    expect(statuses.resolveStatus('task', 'Черновик').name).toBe('Черновик');
    expect(statuses.resolveStatus('release', 'Планируется').name).toBe('Планируется');
    expect(statuses.resolveStatus('calculation', 'Оплачен').name).toBe('Оплачен');

    const foreignStatuses = [
      ['rfc', 'Черновик'],
      ['project', 'Планируется'],
      ['release', 'Оплачен'],
      ['calculation', 'Выполнен'],
      ['task', 'Согласован'],
    ] as const;
    for (const [kind, foreign] of foreignStatuses) {
      expectErrorCode(
        await captureError(() => statuses.resolveStatus(kind, foreign)),
        'STATUS_VALUE_NOT_IN_DICTIONARY',
      );
      expect(statuses.isStatusOf(kind, foreign)).toBe(false);
    }

    expectErrorCode(
      await captureError(() => statuses.getDictionary('job' as StatusDictionaryKind)),
      'UNKNOWN_STATUS_DICTIONARY',
    );
    expectErrorCode(
      await captureError(() => statuses.listStatuses('job' as StatusDictionaryKind)),
      'UNKNOWN_STATUS_DICTIONARY',
    );
  });
});

describe('M-014 hierarchical dictionaries', () => {
  test('orders parent/child nodes, paths and descendants deterministically', async () => {
    const dictionaries = createHierarchicalDictionaryService({ clock: createFixedClock() });

    const created = await dictionaries.createDictionary({ name: 'Проекты', label: 'Проекты' });
    expect(created.createdAt).toBe(FIXED_NOW.toISOString());
    await dictionaries.addNode({ dictionary: 'Проекты', id: 'root', parentId: null, label: 'Все', order: 0 });
    await dictionaries.addNode({ dictionary: 'Проекты', id: 'beta', parentId: 'root', label: 'Бета', order: 20 });
    await dictionaries.addNode({ dictionary: 'Проекты', id: 'alpha', parentId: 'root', label: 'Альфа', order: 10 });
    await dictionaries.addNode({
      dictionary: 'Проекты',
      id: 'alpha-child',
      parentId: 'alpha',
      label: 'Дочерний',
      order: 5,
    });

    expect((await dictionaries.roots('Проекты')).map((node) => node.id)).toEqual(['root']);
    expect((await dictionaries.children('Проекты', 'root')).map((node) => node.id)).toEqual([
      'alpha',
      'beta',
    ]);
    expect(await dictionaries.path('Проекты', 'alpha-child')).toEqual(['root', 'alpha', 'alpha-child']);
    expect((await dictionaries.descendants('Проекты', 'root')).map((node) => node.id)).toEqual([
      'alpha',
      'alpha-child',
      'beta',
    ]);
    expect((await dictionaries.listDictionaries()).map((dictionary) => dictionary.name)).toEqual([
      'Проекты',
    ]);
  });

  test('rejects hierarchy cycles, self-parenting and invalid parents', async () => {
    const dictionaries = createHierarchicalDictionaryService({ clock: createFixedClock() });
    await dictionaries.createDictionary({ name: 'Проекты' });
    await dictionaries.addNode({ dictionary: 'Проекты', id: 'root', parentId: null, label: 'Все' });
    await dictionaries.addNode({ dictionary: 'Проекты', id: 'alpha', parentId: 'root', label: 'Альфа' });

    expectErrorCode(
      await captureError(() =>
        dictionaries.moveNode({ dictionary: 'Проекты', id: 'root', parentId: 'alpha' }),
      ),
      'DICTIONARY_CYCLE',
    );
    expectErrorCode(
      await captureError(() =>
        dictionaries.moveNode({ dictionary: 'Проекты', id: 'alpha', parentId: 'alpha' }),
      ),
      'DICTIONARY_CYCLE',
    );
    expectErrorCode(
      await captureError(() =>
        dictionaries.addNode({ dictionary: 'Проекты', id: 'orphan', parentId: 'missing', label: 'Осиротевший' }),
      ),
      'DICTIONARY_PARENT_NOT_FOUND',
    );
    expectErrorCode(
      await captureError(() =>
        dictionaries.moveNode({ dictionary: 'Проекты', id: 'alpha', parentId: 'missing' }),
      ),
      'DICTIONARY_PARENT_NOT_FOUND',
    );
    expect(await dictionaries.path('Проекты', 'alpha')).toEqual(['root', 'alpha']);
  });

  test('rejects duplicate dictionaries/nodes and unsafe node removal', async () => {
    const dictionaries = createHierarchicalDictionaryService({ clock: createFixedClock() });
    await dictionaries.createDictionary({ name: 'Проекты' });
    await dictionaries.addNode({ dictionary: 'Проекты', id: 'root', parentId: null, label: 'Все' });
    await dictionaries.addNode({ dictionary: 'Проекты', id: 'alpha', parentId: 'root', label: 'Альфа' });

    expectErrorCode(
      await captureError(() => dictionaries.createDictionary({ name: 'Проекты' })),
      'DICTIONARY_ALREADY_EXISTS',
    );
    expectErrorCode(
      await captureError(() =>
        dictionaries.addNode({ dictionary: 'Проекты', id: 'root', parentId: null, label: 'Дубль' }),
      ),
      'DICTIONARY_NODE_EXISTS',
    );
    expectErrorCode(
      await captureError(() => dictionaries.children('НетТакого', null)),
      'DICTIONARY_NOT_FOUND',
    );
    expectErrorCode(
      await captureError(() => dictionaries.removeNode({ dictionary: 'Проекты', id: 'root' })),
      'REFERENCEDATA_POLICY_VIOLATION',
    );
    await dictionaries.removeNode({ dictionary: 'Проекты', id: 'alpha' });
    expectErrorCode(
      await captureError(() => dictionaries.getNode('Проекты', 'alpha')),
      'DICTIONARY_NODE_NOT_FOUND',
    );
  });
});

describe('M-014 predefined value registry', () => {
  test('resolves presets per owner and isolates identical codes', async () => {
    const { predefined, dictionaries } = createReferenceCatalogService({ clock: createFixedClock() });
    await dictionaries.createDictionary({ name: 'Проекты', label: 'Проекты' });
    await dictionaries.addNode({ dictionary: 'Проекты', id: 'internal', parentId: null, label: 'Внутренний' });

    const enumPreset = await predefined.register({
      ownerKind: 'enum',
      owner: 'ТипыЗадач',
      code: 'Default',
      value: 'Разработка',
    });
    expect(enumPreset.valueId).toBe('ТипыЗадач.Разработка');
    expect(enumPreset.valueName).toBe('Разработка');
    expect(enumPreset.label).toBe('Разработка');
    expect(enumPreset.createdAt).toBe(FIXED_NOW.toISOString());
    expect(enumPreset.removedAt).toBeNull();

    const dictionaryPreset = await predefined.register({
      ownerKind: 'dictionary',
      owner: 'Проекты',
      code: 'Default',
      value: 'internal',
    });
    expect(dictionaryPreset.valueId).toBe('internal');
    expect(dictionaryPreset.label).toBe('Внутренний');

    const otherOwner = await predefined.register({
      ownerKind: 'enum',
      owner: 'СтатусыПроекта',
      code: 'Default',
      value: 'Новый',
    });
    expect(otherOwner.valueId).toBe('СтатусыПроекта.Новый');

    expect((await predefined.resolve('enum', 'ТипыЗадач', 'Default')).valueId).toBe('ТипыЗадач.Разработка');
    expect((await predefined.resolve('dictionary', 'Проекты', 'Default')).valueId).toBe('internal');
    expect((await predefined.resolve('enum', 'СтатусыПроекта', 'Default')).valueId).toBe(
      'СтатусыПроекта.Новый',
    );
    expect((await predefined.list('enum', 'ТипыЗадач')).map((record) => record.code)).toEqual(['Default']);
    expect((await predefined.list('dictionary', 'Проекты')).map((record) => record.code)).toEqual([
      'Default',
    ]);
    expect(await predefined.has('enum', 'ТипыЗадач', 'Default')).toBe(true);
  });

  test('rejects unknown owners, unknown values, duplicates and removed references', async () => {
    const { predefined, dictionaries } = createReferenceCatalogService({ clock: createFixedClock() });
    await dictionaries.createDictionary({ name: 'Проекты' });
    await dictionaries.addNode({ dictionary: 'Проекты', id: 'internal', parentId: null, label: 'Внутренний' });
    await predefined.register({ ownerKind: 'enum', owner: 'ТипыЗадач', code: 'Default', value: 'Разработка' });

    expectErrorCode(
      await captureError(() =>
        predefined.register({ ownerKind: 'enum', owner: 'НетТакогоEnum', code: 'X', value: 'Y' }),
      ),
      'PREDEFINED_OWNER_NOT_FOUND',
    );
    expectErrorCode(
      await captureError(() =>
        predefined.register({ ownerKind: 'dictionary', owner: 'НетТакогоСправочника', code: 'X', value: 'Y' }),
      ),
      'PREDEFINED_OWNER_NOT_FOUND',
    );
    expectErrorCode(
      await captureError(() =>
        predefined.register({ ownerKind: 'enum', owner: 'ТипыЗадач', code: 'X', value: 'НетТакого' }),
      ),
      'PREDEFINED_VALUE_NOT_FOUND',
    );
    expectErrorCode(
      await captureError(() =>
        predefined.register({ ownerKind: 'enum', owner: 'ТипыЗадач', code: 'Default', value: 'Баг' }),
      ),
      'PREDEFINED_VALUE_EXISTS',
    );
    expectErrorCode(
      await captureError(() => predefined.resolve('enum', 'ТипыЗадач', 'НетТакого')),
      'PREDEFINED_VALUE_NOT_FOUND',
    );

    await predefined.remove('enum', 'ТипыЗадач', 'Default');
    expectErrorCode(
      await captureError(() => predefined.resolve('enum', 'ТипыЗадач', 'Default')),
      'PREDEFINED_VALUE_REMOVED',
    );
    expect(await predefined.has('enum', 'ТипыЗадач', 'Default')).toBe(false);
    expect((await predefined.list('enum', 'ТипыЗадач')).length).toBe(0);
    expectErrorCode(
      await captureError(() => predefined.remove('enum', 'ТипыЗадач', 'Default')),
      'PREDEFINED_VALUE_REMOVED',
    );

    await predefined.register({
      ownerKind: 'dictionary',
      owner: 'Проекты',
      code: 'DefaultProject',
      value: 'internal',
    });
    await dictionaries.removeNode({ dictionary: 'Проекты', id: 'internal' });
    expectErrorCode(
      await captureError(() => predefined.resolve('dictionary', 'Проекты', 'DefaultProject')),
      'PREDEFINED_VALUE_REMOVED',
    );
  });

  test('excludes presets from list() when their enum target no longer exists', async () => {
    const { catalog, removeEnum } = createRemovableEnumCatalog(createEnumCatalog());
    const dictionaries = createHierarchicalDictionaryService({ clock: createFixedClock() });
    const repository = createInMemoryPredefinedValueRepository();
    const predefined = createPredefinedValueRegistry({
      catalog,
      dictionaries,
      repository,
      clock: createFixedClock(),
    });

    await predefined.register({
      ownerKind: 'enum',
      owner: 'ТипыЗадач',
      code: 'Default',
      value: 'Разработка',
    });
    expect((await predefined.list('enum', 'ТипыЗадач')).map((record) => record.code)).toEqual([
      'Default',
    ]);

    removeEnum('ТипыЗадач');

    const stored = await repository.list('enum', 'ТипыЗадач');
    expect(stored).toHaveLength(1);
    expect(stored[0]?.removedAt).toBeNull();
    expect(await predefined.list('enum', 'ТипыЗадач')).toEqual([]);
    expect(await predefined.has('enum', 'ТипыЗадач', 'Default')).toBe(false);
    expectErrorCode(
      await captureError(() => predefined.resolve('enum', 'ТипыЗадач', 'Default')),
      'PREDEFINED_VALUE_REMOVED',
    );
  });

  test('excludes presets from list() when their dictionary node was removed', async () => {
    const catalog = createEnumCatalog();
    const dictionaries = createHierarchicalDictionaryService({ clock: createFixedClock() });
    const repository = createInMemoryPredefinedValueRepository();
    const predefined = createPredefinedValueRegistry({
      catalog,
      dictionaries,
      repository,
      clock: createFixedClock(),
    });

    await dictionaries.createDictionary({ name: 'Проекты', label: 'Проекты' });
    await dictionaries.addNode({
      dictionary: 'Проекты',
      id: 'internal',
      parentId: null,
      label: 'Внутренний',
    });
    await predefined.register({
      ownerKind: 'dictionary',
      owner: 'Проекты',
      code: 'DefaultProject',
      value: 'internal',
    });
    expect((await predefined.list('dictionary', 'Проекты')).map((record) => record.code)).toEqual([
      'DefaultProject',
    ]);

    await dictionaries.removeNode({ dictionary: 'Проекты', id: 'internal' });

    const stored = await repository.list('dictionary', 'Проекты');
    expect(stored).toHaveLength(1);
    expect(stored[0]?.removedAt).toBeNull();
    expect(await predefined.list('dictionary', 'Проекты')).toEqual([]);
    expect(await predefined.has('dictionary', 'Проекты', 'DefaultProject')).toBe(false);
    expectErrorCode(
      await captureError(() => predefined.resolve('dictionary', 'Проекты', 'DefaultProject')),
      'PREDEFINED_VALUE_REMOVED',
    );
  });
});

describe('M-014 custom property sets', () => {
  test('supports every typed definition and validates values', async () => {
    const { customProperties } = createReferenceCatalogService({ clock: createFixedClock() });
    await customProperties.defineProperty({
      ownerKind: 'task',
      code: 'segment',
      label: 'Сегмент',
      type: 'string',
    });
    await customProperties.defineProperty({
      ownerKind: 'task',
      code: 'estimate',
      label: 'Оценка',
      type: 'number',
    });
    await customProperties.defineProperty({
      ownerKind: 'task',
      code: 'urgent',
      label: 'Срочно',
      type: 'boolean',
    });
    await customProperties.defineProperty({
      ownerKind: 'task',
      code: 'deadline',
      label: 'Срок',
      type: 'date',
    });
    await customProperties.defineProperty({
      ownerKind: 'task',
      code: 'priority',
      label: 'Приоритет',
      type: 'enumRef',
      enumName: 'ПриоритетыЗадач',
    });

    const stringValue = await customProperties.setValue({
      ownerKind: 'task',
      ownerId: 'task-1',
      code: 'segment',
      value: 'VIP',
    });
    expect(stringValue.value).toBe('VIP');
    expect(stringValue.type).toBe('string');
    expect(stringValue.updatedAt).toBe(FIXED_NOW.toISOString());

    expect(
      (
        await customProperties.setValue({
          ownerKind: 'task',
          ownerId: 'task-1',
          code: 'estimate',
          value: 12.5,
        })
      ).value,
    ).toBe(12.5);
    expect(
      (
        await customProperties.setValue({
          ownerKind: 'task',
          ownerId: 'task-1',
          code: 'urgent',
          value: true,
        })
      ).value,
    ).toBe(true);
    expect(
      (
        await customProperties.setValue({
          ownerKind: 'task',
          ownerId: 'task-1',
          code: 'deadline',
          value: '2026-12-31',
        })
      ).value,
    ).toBe('2026-12-31');
    const priority = await customProperties.setValue({
      ownerKind: 'task',
      ownerId: 'task-1',
      code: 'priority',
      value: 'Высокий',
    });
    expect(priority.value).toBe('ПриоритетыЗадач.Высокий');
    expect(priority.type).toBe('enumRef');

    expect((await customProperties.getValue('task', 'task-1', 'priority')).value).toBe(
      'ПриоритетыЗадач.Высокий',
    );
    expect((await customProperties.listDefinitions('task')).map((definition) => definition.code)).toEqual([
      'deadline',
      'estimate',
      'priority',
      'segment',
      'urgent',
    ]);
  });

  test('isolates values by owner id, owner kind and property definition', async () => {
    const { customProperties } = createReferenceCatalogService({ clock: createFixedClock() });
    await customProperties.defineProperty({
      ownerKind: 'task',
      code: 'segment',
      label: 'Сегмент',
      type: 'string',
    });
    await customProperties.defineProperty({
      ownerKind: 'project',
      code: 'segment',
      label: 'Сегмент',
      type: 'string',
    });
    await customProperties.setValue({
      ownerKind: 'task',
      ownerId: 'task-1',
      code: 'segment',
      value: 'VIP',
    });
    await customProperties.setValue({
      ownerKind: 'task',
      ownerId: 'task-2',
      code: 'segment',
      value: 'SMB',
    });
    await customProperties.setValue({
      ownerKind: 'project',
      ownerId: 'task-1',
      code: 'segment',
      value: 'Enterprise',
    });

    expect((await customProperties.getValue('task', 'task-1', 'segment')).value).toBe('VIP');
    expect((await customProperties.getValue('task', 'task-2', 'segment')).value).toBe('SMB');
    expect((await customProperties.getValue('project', 'task-1', 'segment')).value).toBe('Enterprise');
    expect((await customProperties.listValues('task', 'task-1')).map((value) => value.code)).toEqual([
      'segment',
    ]);
    expect((await customProperties.listValues('project', 'task-1')).map((value) => value.code)).toEqual([
      'segment',
    ]);

    expect(
      (await captureError(() => customProperties.getValue('project', 'task-2', 'segment'))).code,
    ).toBe('CUSTOM_PROPERTY_VALUE_NOT_FOUND');
  });

  test('rejects type mismatches, bad dates and unknown enum references', async () => {
    const { customProperties } = createReferenceCatalogService({ clock: createFixedClock() });
    await customProperties.defineProperty({
      ownerKind: 'task',
      code: 'estimate',
      label: 'Оценка',
      type: 'number',
    });
    await customProperties.defineProperty({
      ownerKind: 'task',
      code: 'deadline',
      label: 'Срок',
      type: 'date',
    });
    await customProperties.defineProperty({
      ownerKind: 'task',
      code: 'priority',
      label: 'Приоритет',
      type: 'enumRef',
      enumName: 'ПриоритетыЗадач',
    });

    expectErrorCode(
      await captureError(() =>
        customProperties.setValue({ ownerKind: 'task', ownerId: 'task-1', code: 'estimate', value: '12' }),
      ),
      'CUSTOM_PROPERTY_TYPE_MISMATCH',
    );
    expectErrorCode(
      await captureError(() =>
        customProperties.setValue({ ownerKind: 'task', ownerId: 'task-1', code: 'deadline', value: '2026-02-30' }),
      ),
      'CUSTOM_PROPERTY_TYPE_MISMATCH',
    );
    expectErrorCode(
      await captureError(() =>
        customProperties.setValue({ ownerKind: 'task', ownerId: 'task-1', code: 'deadline', value: '31.12.2026' }),
      ),
      'CUSTOM_PROPERTY_TYPE_MISMATCH',
    );
    expectErrorCode(
      await captureError(() =>
        customProperties.setValue({ ownerKind: 'task', ownerId: 'task-1', code: 'priority', value: 'НетТакого' }),
      ),
      'CUSTOM_PROPERTY_ENUM_REF_NOT_FOUND',
    );
    expectErrorCode(
      await captureError(() =>
        customProperties.defineProperty({
          ownerKind: 'task',
          code: 'badEnum',
          label: 'Плохая ссылка',
          type: 'enumRef',
          enumName: 'НетТакогоEnum',
        }),
      ),
      'CUSTOM_PROPERTY_ENUM_REF_NOT_FOUND',
    );
    expectErrorCode(
      await captureError(() =>
        customProperties.defineProperty({
          ownerKind: 'task',
          code: 'strayEnum',
          label: 'Лишняя ссылка',
          type: 'string',
          enumName: 'ТипыЗадач',
        }),
      ),
      'REFERENCEDATA_INVALID_INPUT',
    );
    expectErrorCode(
      await captureError(() =>
        customProperties.defineProperty({
          ownerKind: 'task',
          code: 'invalidType',
          label: 'Тип',
          type: 'money' as CustomPropertyType,
        }),
      ),
      'REFERENCEDATA_INVALID_INPUT',
    );
    expectErrorCode(
      await captureError(() =>
        customProperties.defineProperty({ ownerKind: 'task', code: 'estimate', label: 'Дубль', type: 'number' }),
      ),
      'CUSTOM_PROPERTY_DEFINITION_EXISTS',
    );
  });

  test('rejects unknown/removed definitions, enforces required values and clears values', async () => {
    const { customProperties } = createReferenceCatalogService({ clock: createFixedClock() });
    await customProperties.defineProperty({
      ownerKind: 'rfc',
      code: 'channel',
      label: 'Канал',
      type: 'string',
      required: true,
    });
    await customProperties.defineProperty({
      ownerKind: 'rfc',
      code: 'optional',
      label: 'Необязательное',
      type: 'string',
    });

    expectErrorCode(
      await captureError(() => customProperties.assertRequiredValues('rfc', 'rfc-1')),
      'CUSTOM_PROPERTY_REQUIRED_MISSING',
    );
    await customProperties.setValue({ ownerKind: 'rfc', ownerId: 'rfc-1', code: 'channel', value: 'mail' });
    await customProperties.assertRequiredValues('rfc', 'rfc-1');

    expectErrorCode(
      await captureError(() =>
        customProperties.setValue({ ownerKind: 'rfc', ownerId: 'rfc-1', code: 'missing', value: 'x' }),
      ),
      'CUSTOM_PROPERTY_DEFINITION_NOT_FOUND',
    );
    expectErrorCode(
      await captureError(() => customProperties.getValue('rfc', 'rfc-1', 'missing')),
      'CUSTOM_PROPERTY_DEFINITION_NOT_FOUND',
    );

    const cleared = await customProperties.clearValues('rfc', 'rfc-1');
    expect(cleared).toBe(1);
    expectErrorCode(
      await captureError(() => customProperties.getValue('rfc', 'rfc-1', 'channel')),
      'CUSTOM_PROPERTY_VALUE_NOT_FOUND',
    );

    await customProperties.setValue({ ownerKind: 'rfc', ownerId: 'rfc-1', code: 'channel', value: 'mail' });
    const removedValues = await customProperties.removeDefinition('rfc', 'channel');
    expect(removedValues).toBe(1);
    expectErrorCode(
      await captureError(() => customProperties.getValue('rfc', 'rfc-1', 'channel')),
      'CUSTOM_PROPERTY_DEFINITION_NOT_FOUND',
    );

    await customProperties.defineProperty({
      ownerKind: 'rfc',
      code: 'externalRef',
      label: 'Внешняя ссылка',
      type: 'string',
    });
    await customProperties.setValue({
      ownerKind: 'rfc',
      ownerId: 'rfc-1',
      code: 'externalRef',
      value: 'EXT-1',
    });
    expect((await customProperties.getValue('rfc', 'rfc-1', 'externalRef')).value).toBe('EXT-1');
  });
});

describe('M-014 markers, composition and log hygiene', () => {
  test('emits exact enum and preset markers for success and rejection paths', async () => {
    const messages: string[] = [];
    const logger = createCapturingLogger(messages);
    const service = createReferenceCatalogService({ clock: createFixedClock(), logger });

    expect(ENUM_VALIDATE_MARKER).toBe('[ReferenceData][EnumCatalog][BLOCK_VALIDATE_ENUM]');
    expect(PREDEFINED_RESOLVE_MARKER).toBe(
      '[ReferenceData][PredefinedValueRegistry][BLOCK_RESOLVE_VALUE]',
    );
    expect(CUSTOM_PROPERTY_VALIDATE_MARKER).toBe(
      '[ReferenceData][CustomPropertyService][BLOCK_VALIDATE_PROPERTY]',
    );

    // Construction already logs the catalogue marker; clear it so assertions prove later get() calls.
    expect(messages).toContain(`${ENUM_VALIDATE_MARKER} canonical catalogue indexed: 38 enums`);
    messages.length = 0;

    service.catalog.get('ТипыЗадач');
    expect(messages).toEqual([`${ENUM_VALIDATE_MARKER} validated enum ТипыЗадач`]);
    messages.length = 0;

    expectErrorCode(await captureError(() => service.catalog.get('НетТакогоEnum')), 'UNKNOWN_ENUM');
    expect(messages).toEqual([`${ENUM_VALIDATE_MARKER} validation rejected`]);
    messages.length = 0;

    await service.dictionaries.createDictionary({ name: 'Проекты' });
    await service.predefined.register({
      ownerKind: 'enum',
      owner: 'ТипыЗадач',
      code: 'Default',
      value: 'Разработка',
    });
    messages.length = 0;

    await service.predefined.resolve('enum', 'ТипыЗадач', 'Default');
    expect(messages).toEqual([
      `${ENUM_VALIDATE_MARKER} validated enum ТипыЗадач`,
      `${PREDEFINED_RESOLVE_MARKER} resolved enum/ТипыЗадач/Default`,
    ]);
    messages.length = 0;

    expectErrorCode(
      await captureError(() => service.predefined.resolve('enum', 'ТипыЗадач', 'Missing')),
      'PREDEFINED_VALUE_NOT_FOUND',
    );
    expect(messages).toEqual([
      `${PREDEFINED_RESOLVE_MARKER} resolution rejected: unknown predefined value`,
    ]);
    messages.length = 0;

    const payloadSentinel = 'PAYLOAD-СЕКРЕТ-42';
    const ownerSentinel = 'person-secret-1';
    await service.customProperties.defineProperty({
      ownerKind: 'employee',
      code: 'rate',
      label: 'Ставка',
      type: 'string',
    });
    await service.customProperties.setValue({
      ownerKind: 'employee',
      ownerId: ownerSentinel,
      code: 'rate',
      value: payloadSentinel,
    });
    await service.predefined.resolve('enum', 'ТипыЗадач', 'Default');

    expect(messages).toEqual([
      `${CUSTOM_PROPERTY_VALIDATE_MARKER} value validated rate/string`,
      `${ENUM_VALIDATE_MARKER} validated enum ТипыЗадач`,
      `${PREDEFINED_RESOLVE_MARKER} resolved enum/ТипыЗадач/Default`,
    ]);
    expect(messages.every((message) => !message.includes(payloadSentinel))).toBe(true);
    expect(messages.every((message) => !message.includes(ownerSentinel))).toBe(true);
  });

  test('wires one frozen ReferenceCatalogService with all five surfaces', () => {
    const service = createReferenceCatalogService();

    expect(Object.isFrozen(service)).toBe(true);
    expect(service.catalog.count).toBe(38);
    expect(service.statuses.listDictionaries()).toHaveLength(5);
    expect(typeof service.dictionaries.createDictionary).toBe('function');
    expect(typeof service.predefined.resolve).toBe('function');
    expect(typeof service.customProperties.setValue).toBe('function');
  });

  test('supports independent in-memory wiring for isolated services', async () => {
    const first = createCustomPropertyService({ catalog: createEnumCatalog() });
    const second = createCustomPropertyService({ catalog: createEnumCatalog() });

    await first.defineProperty({ ownerKind: 'task', code: 'segment', label: 'Сегмент', type: 'string' });
    await first.setValue({ ownerKind: 'task', ownerId: 'task-1', code: 'segment', value: 'VIP' });

    expect((await first.getValue('task', 'task-1', 'segment')).value).toBe('VIP');
    expectErrorCode(
      await captureError(() => second.getDefinition('task', 'segment')),
      'CUSTOM_PROPERTY_DEFINITION_NOT_FOUND',
    );
  });
});
