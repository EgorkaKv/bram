/* eslint-disable solid/reactivity -- здесь реализуется сам сигнал, геттер и сеттер отдаются наружу */
import type { Signal } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";

/**
 * Хранилище для createResource: новые данные сливаются со старыми по `id`
 * (reconcile), а не заменяют их. Перезапрос после живого события обновляет
 * только изменившиеся элементы: DOM, раскрытые блоки и вложенные ресурсы
 * остальных элементов сохраняются.
 *
 * Использование: createResource(fetcher, { storage: reconciled })
 */
export function reconciled<T>(value: T | undefined): Signal<T | undefined> {
  const [store, setStore] = createStore<{ value: T | undefined }>({ value });
  return [
    () => store.value,
    (v: unknown) => {
      const next = typeof v === "function" ? (v as (prev: T | undefined) => T)(unwrap(store).value) : v;
      setStore("value", reconcile(next as T, { key: "id" }));
      return store.value;
    },
  ] as Signal<T | undefined>;
}
