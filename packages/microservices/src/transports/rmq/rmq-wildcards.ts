import {
  RMQ_MAX_SHORT_STRING_LENGTH,
  RMQ_SEPARATOR,
  RMQ_WILDCARD_ALL,
  RMQ_WILDCARD_SINGLE,
} from './rmq.constants';

/** Whether a pattern has `*` or `#` in it. */
export const isWildcardPattern = (pattern: string): boolean =>
  pattern.includes(RMQ_WILDCARD_ALL) || pattern.includes(RMQ_WILDCARD_SINGLE);

interface TopicNode {
  readonly id: number;
  readonly words: Map<string, TopicNode>;
  /** The child for a `*` word. */
  one?: TopicNode;
  /** The child for a `#` word. */
  many?: TopicNode;
  /** The index of the earliest pattern that ends here, or Infinity. */
  first: number;
}

/** A routing key or pattern as AMQP words: the empty string is no words at all. */
const wordsOf = (text: string): string[] => (text ? text.split(RMQ_SEPARATOR) : []);

/**
 * A set of AMQP topic patterns, matched by the topic exchange rules: a routing key is a list
 * of words split on ".", `*` stands for exactly one word (which may be empty) and `#` for
 * zero or more. `*` and `#` are wildcards only as whole words; `a#` is a plain word.
 *
 * The patterns are compiled once into a trie, so a key is tested against all of them in one
 * walk rather than one pass per pattern. With a `#` in the trie the walk records each
 * (node, word position) it visits, so its cost is bounded by trie size × key length however
 * the patterns stack `#` and `*`: a key read off the network cannot make it blow up. Without
 * one, each node is reached at most once anyway. A key over 255 UTF-16 units (more than any
 * routing key the broker delivers) matches nothing.
 */
export class RmqTopicIndex {
  private readonly patterns: string[] = [];
  private nodes = 0;
  private hasMany = false;
  private readonly root = this.node();

  constructor(patterns: Iterable<string> = []) {
    for (const pattern of patterns) this.add(pattern);
  }

  get size(): number {
    return this.patterns.length;
  }

  /** The earliest added pattern that matches the routing key, if any. */
  match(routingKey: string): string | undefined {
    if (this.patterns.length === 0 || routingKey.length > RMQ_MAX_SHORT_STRING_LENGTH) return;

    const words = wordsOf(routingKey);
    const n = words.length;
    const width = n + 1;
    const seen = this.hasMany ? new Uint8Array(this.nodes * width) : undefined;
    let best = Infinity;

    const visit = (node: TopicNode, at: number): void => {
      if (seen) {
        if (seen[node.id * width + at] === 1) return;

        seen[node.id * width + at] = 1;
      }

      // `#` takes any number of the remaining words, none included. A `#` node has one
      // parent, so once it has been reached at a position it has been reached at every later
      // one: the loop stops there, which keeps the walk linear in the key per node.
      const many = node.many;

      if (many)
        for (let next = at; next <= n && seen![many.id * width + next] === 0; next++)
          visit(many, next);

      if (at === n) {
        if (node.first < best) best = node.first;

        return;
      }

      const exact = node.words.get(words[at]!);

      if (exact) visit(exact, at + 1);

      if (node.one) visit(node.one, at + 1);
    };

    visit(this.root, 0);

    return best === Infinity ? undefined : this.patterns[best];
  }

  private add(pattern: string): void {
    let node = this.root;
    let afterMany = false;

    for (const word of wordsOf(pattern)) {
      // "#.#" matches exactly what "#" does; folding the run keeps the trie small.
      if (word === RMQ_WILDCARD_ALL) {
        if (!afterMany) node = node.many ??= this.node();

        this.hasMany = true;
        afterMany = true;
        continue;
      }

      afterMany = false;

      if (word === RMQ_WILDCARD_SINGLE) node = node.one ??= this.node();
      else {
        let child = node.words.get(word);

        if (!child) node.words.set(word, (child = this.node()));

        node = child;
      }
    }

    if (node.first === Infinity) node.first = this.patterns.length;

    this.patterns.push(pattern);
  }

  private node(): TopicNode {
    return { id: this.nodes++, words: new Map(), first: Infinity };
  }
}
