// Both imports are private Worker modules, separate from the static assets binding.
import binary from "./assets/forest.bin";
import info from "./assets/catalog.json" with {type: "json"};

export const catalog = info.catalog;
export const coverageData = info.coverage;

function view(name, Type) {
  const {offset, count} = info.buffers[name];
  return new Type(binary, offset, count);
}

const shared = {
  feature: view("feature", Int8Array), threshold: view("threshold", Float64Array),
  value: view("value", Float64Array),
  left: view("left", Int32Array), right: view("right", Int32Array),
  cutIndex: view("cutIndex", Int16Array), cuts: view("allCuts", Float32Array),
  jumps: view("allJumps", Float64Array),
};
const roots = view("roots", Int32Array);
const defaults = view("defaults", Float32Array);
const pairIndex = new Map(info.keys.map(([fish, chemical], i) => [fish + "/" + chemical, i]));
const treeLists = new Map();
const starts = view("stepsStart", Int32Array);
const allCuts = view("cuts", Float32Array);
const allJumps = view("jumps", Float64Array);
const allFactors = view("factors", Float64Array);

export function defaultSteps(fish, chemical) {
  const pair = pairIndex.get(fish + "/" + chemical);
  if (pair === undefined) throw new RangeError("模型中无此鱼种和物质组合");
  const first = starts[pair], end = starts[pair + 1];
  return {
    cuts: allCuts.subarray(first, end),
    jumps: allJumps.subarray(first, end),
    factors: allFactors.subarray(first + pair, end + pair + 1),
  };
}

export function forestInputs(fish, chemical, settings = {}) {
  const pair = pairIndex.get(fish + "/" + chemical);
  if (pair === undefined) throw new RangeError("模型中无此鱼种和物质组合");
  const start = pair * info.fixedLength;
  const fixed = defaults.slice(start, start + info.fixedLength);
  for (const [key, value] of Object.entries(settings)) {
    if (!Object.hasOwn(info.positions, key)) throw new RangeError("模型中无此可调变量");
    fixed[info.positions[key]] = value;
  }
  if (!treeLists.has(pair)) {
    const base = pair * info.treeCount;
    treeLists.set(pair, Array.from(roots.subarray(base, base + info.treeCount),
      root => ({...shared, root})));
  }
  return {fixed, trees: treeLists.get(pair)};
}
