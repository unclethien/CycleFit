/**
 * Bans fanning out queries on one transaction with `Promise.all` and friends.
 *
 * A transaction holds a single connection. node-postgres 8 quietly queues a
 * second concurrent query on it; node-postgres 9 throws. Nothing else fails
 * while the pool is on 8, so this rule is the guard.
 *
 * It is scope-aware, which a plain selector cannot be. A call is reported when
 * its arguments hold a reference to a transaction handle (a variable named
 * `tx`, `trx`, `runner` or `executor`) that is declared OUTSIDE the call:
 *
 *   Promise.all([q(tx), r(tx)])                      reported
 *   Promise.all([tx.select(), tx.select()])          reported
 *   Promise.all(items.map((i) => f(tx, i)))          reported
 *   Promise.all(ids.map((id) =>
 *     db.transaction(async (tx) => tx.select())))    fine: each `tx` is its own
 *                                                    transaction, declared
 *                                                    inside the call
 *   Promise.all([o.runner(), x.tx])                  fine: property names are
 *                                                    not references
 *
 * Blind spots, which no lint rule can close, so they stay a review concern:
 *   - promises built before the call (`const a = tx.select(); Promise.all([a])`)
 *   - a handle under another name (`conn`, `client`) or one reached through a
 *     `db` variable that is really a transaction; helpers that accept either
 *     must therefore stay sequential
 *   - fan-out through a combinator other than the four listed
 */

const HANDLE_NAMES = new Set(["tx", "trx", "runner", "executor"]);
const COMBINATORS = new Set(["all", "allSettled", "race", "any"]);

function isInside(inner, outer) {
  return inner[0] >= outer[0] && inner[1] <= outer[1];
}

/** Every reference made within `range`, descending only into scopes inside it. */
function* referencesWithin(scope, range) {
  for (const reference of scope.references) {
    if (isInside(reference.identifier.range, range)) yield reference;
  }
  for (const child of scope.childScopes) {
    if (isInside(child.block.range, range)) yield* referencesWithin(child, range);
  }
}

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      concurrent:
        "A transaction has one connection: await its queries one after another instead of fanning them out with Promise.all.",
    },
  },
  create(context) {
    const { sourceCode } = context;

    return {
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type !== "MemberExpression" ||
          callee.computed ||
          callee.object.type !== "Identifier" ||
          callee.object.name !== "Promise" ||
          callee.property.type !== "Identifier" ||
          !COMBINATORS.has(callee.property.name)
        ) {
          return;
        }

        const range = node.range;
        for (const reference of referencesWithin(sourceCode.getScope(node), range)) {
          if (!HANDLE_NAMES.has(reference.identifier.name)) continue;

          // Declared inside the call (a nested callback's own parameter): that
          // handle is a separate transaction, not the one being fanned out.
          const declaredAt = reference.resolved?.scope.block.range;
          if (declaredAt && isInside(declaredAt, range)) continue;

          context.report({ node: reference.identifier, messageId: "concurrent" });
          return;
        }
      },
    };
  },
};

const plugin = { rules: { "no-concurrent-transaction-queries": rule } };

export default plugin;
