/**
 * Wraps a value so React's dev-mode render logging can't enumerate it.
 *
 * In development React diffs the props of every re-rendered component and walks
 * plain objects with `for...in`, which visits every index of a typed array. Passing
 * multi-million-entry heightfield or mesh arrays as props therefore freezes the tab.
 * The wrapped value lives in a private field, so there is nothing to enumerate.
 */
export class Opaque<T> {
  readonly #value: T

  constructor(value: T) {
    this.#value = value
  }

  get value(): T {
    return this.#value
  }
}
