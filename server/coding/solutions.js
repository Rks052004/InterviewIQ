// Model solutions and explanations for the coding bank, shown to the
// candidate in the report after the coding test ends (never before).
//
// Each language entry is the BODY of the function only; harness.js puts it
// into the generated starter code (see solutionCode()). Bodies are written
// with 4-space indentation per level; JavaScript is shown with 2 spaces.
// `node coding/verify.js` runs every solution against every test.
const r = String.raw;

module.exports = {
  "sum-of-array": {
    explanation:
      "Walk through the array once and add each element to a running total that starts at 0. Starting from 0 also gives the right answer (0) for an empty array.",
    complexity: "O(n) time, O(1) extra space.",
    javascript: r`let total = 0;
for (const x of nums) {
    total += x;
}
return total;`,
    java: r`int total = 0;
for (int x : nums) {
    total += x;
}
return total;`,
    c: r`int total = 0;
for (int i = 0; i < numsSize; i++) {
    total += nums[i];
}
return total;`,
    cpp: r`int total = 0;
for (int x : nums) {
    total += x;
}
return total;`,
  },

  "find-max": {
    explanation:
      "Take the first element as the largest so far, then compare it with every other element and keep the bigger one. Don't start from 0: if every number is negative, 0 would be wrong.",
    complexity: "O(n) time, O(1) extra space.",
    javascript: r`let best = nums[0];
for (const x of nums) {
    if (x > best) best = x;
}
return best;`,
    java: r`int best = nums[0];
for (int x : nums) {
    if (x > best) best = x;
}
return best;`,
    c: r`int best = nums[0];
for (int i = 1; i < numsSize; i++) {
    if (nums[i] > best) best = nums[i];
}
return best;`,
    cpp: r`int best = nums[0];
for (int x : nums) {
    if (x > best) best = x;
}
return best;`,
  },

  "is-palindrome": {
    explanation:
      "Use two pointers, one at each end of the word. Compare the characters and move both pointers inward; if any pair differs the word is not a palindrome. If the pointers meet without a mismatch, it is.",
    complexity: "O(n) time, O(1) extra space.",
    javascript: r`let i = 0;
let j = s.length - 1;
while (i < j) {
    if (s[i] !== s[j]) return false;
    i++;
    j--;
}
return true;`,
    java: r`int i = 0, j = s.length() - 1;
while (i < j) {
    if (s.charAt(i) != s.charAt(j)) return false;
    i++;
    j--;
}
return true;`,
    c: r`int i = 0, j = (int)strlen(s) - 1;
while (i < j) {
    if (s[i] != s[j]) return false;
    i++;
    j--;
}
return true;`,
    cpp: r`int i = 0, j = (int)s.size() - 1;
while (i < j) {
    if (s[i] != s[j]) return false;
    i++;
    j--;
}
return true;`,
  },

  "count-vowels": {
    explanation: "Go through the word one character at a time and count the ones that are a, e, i, o or u.",
    complexity: "O(n) time, O(1) extra space.",
    javascript: r`let count = 0;
for (const c of s) {
    if ("aeiou".includes(c)) count++;
}
return count;`,
    java: r`int count = 0;
for (char c : s.toCharArray()) {
    if ("aeiou".indexOf(c) >= 0) count++;
}
return count;`,
    c: r`int count = 0;
for (int i = 0; s[i] != '\0'; i++) {
    if (strchr("aeiou", s[i])) count++;
}
return count;`,
    cpp: r`int count = 0;
for (char c : s) {
    if (string("aeiou").find(c) != string::npos) count++;
}
return count;`,
  },

  "reverse-array": {
    explanation:
      "Create a new array of the same length and fill position i with the element at position n - 1 - i. An empty array simply gives an empty result.",
    complexity: "O(n) time, O(n) extra space for the result.",
    javascript: r`const result = [];
for (let i = nums.length - 1; i >= 0; i--) {
    result.push(nums[i]);
}
return result;`,
    java: r`int n = nums.length;
int[] result = new int[n];
for (int i = 0; i < n; i++) {
    result[i] = nums[n - 1 - i];
}
return result;`,
    c: r`int* result = malloc(sizeof(int) * (numsSize > 0 ? numsSize : 1));
for (int i = 0; i < numsSize; i++) {
    result[i] = nums[numsSize - 1 - i];
}
*returnSize = numsSize;
return result;`,
    cpp: r`vector<int> result(nums.rbegin(), nums.rend());
return result;`,
  },

  gcd: {
    explanation:
      "Euclid's algorithm: gcd(a, b) = gcd(b, a mod b), and gcd(a, 0) = a. Keep replacing (a, b) with (b, a % b) until b becomes 0; then a is the answer.",
    complexity: "O(log(min(a, b))) time, O(1) extra space.",
    javascript: r`while (b !== 0) {
    const rest = a % b;
    a = b;
    b = rest;
}
return a;`,
    java: r`while (b != 0) {
    int rest = a % b;
    a = b;
    b = rest;
}
return a;`,
    c: r`while (b != 0) {
    int rest = a % b;
    a = b;
    b = rest;
}
return a;`,
    cpp: r`while (b != 0) {
    int rest = a % b;
    a = b;
    b = rest;
}
return a;`,
  },

  "two-sum": {
    explanation:
      "For each number, the partner it needs is target - number. Keep a hash map from each value seen so far to its index; if the needed partner is already in the map, you have both indices. One pass is enough. (The C version below uses two nested loops instead of a hash map to stay short - that is O(n^2) but still correct.)",
    complexity: "O(n) time and O(n) extra space with a hash map.",
    javascript: r`const seen = new Map();
for (let i = 0; i < nums.length; i++) {
    const need = target - nums[i];
    if (seen.has(need)) return [seen.get(need), i];
    seen.set(nums[i], i);
}
return [];`,
    java: r`Map<Integer, Integer> seen = new HashMap<>();
for (int i = 0; i < nums.length; i++) {
    int need = target - nums[i];
    if (seen.containsKey(need)) return new int[]{seen.get(need), i};
    seen.put(nums[i], i);
}
return new int[0];`,
    c: r`int* result = malloc(2 * sizeof(int));
*returnSize = 0;
for (int i = 0; i < numsSize; i++) {
    for (int j = i + 1; j < numsSize; j++) {
        if (nums[i] + nums[j] == target) {
            result[0] = i;
            result[1] = j;
            *returnSize = 2;
            return result;
        }
    }
}
return result;`,
    cpp: r`unordered_map<int, int> seen;
for (int i = 0; i < (int)nums.size(); i++) {
    int need = target - nums[i];
    if (seen.count(need)) return {seen[need], i};
    seen[nums[i]] = i;
}
return {};`,
  },

  "valid-anagram": {
    explanation:
      "Two words are anagrams when every letter appears the same number of times in both. If the lengths differ they can't be. Otherwise count letters with an array of 26: add one for each letter of s, subtract one for each letter of t; the words are anagrams only if every count ends at 0.",
    complexity: "O(n) time, O(1) extra space (26 counters).",
    javascript: r`if (s.length !== t.length) return false;
const count = new Array(26).fill(0);
for (let i = 0; i < s.length; i++) {
    count[s.charCodeAt(i) - 97]++;
    count[t.charCodeAt(i) - 97]--;
}
return count.every((c) => c === 0);`,
    java: r`if (s.length() != t.length()) return false;
int[] count = new int[26];
for (int i = 0; i < s.length(); i++) {
    count[s.charAt(i) - 'a']++;
    count[t.charAt(i) - 'a']--;
}
for (int c : count) {
    if (c != 0) return false;
}
return true;`,
    c: r`if (strlen(s) != strlen(t)) return false;
int count[26] = {0};
for (int i = 0; s[i] != '\0'; i++) {
    count[s[i] - 'a']++;
    count[t[i] - 'a']--;
}
for (int i = 0; i < 26; i++) {
    if (count[i] != 0) return false;
}
return true;`,
    cpp: r`if (s.size() != t.size()) return false;
int count[26] = {0};
for (size_t i = 0; i < s.size(); i++) {
    count[s[i] - 'a']++;
    count[t[i] - 'a']--;
}
for (int c : count) {
    if (c != 0) return false;
}
return true;`,
  },

  "first-unique-char": {
    explanation:
      "Two passes: first count how many times each letter appears, then walk the word again and return the first index whose letter has a count of 1. If none does, return -1.",
    complexity: "O(n) time, O(1) extra space (26 counters).",
    javascript: r`const count = new Array(26).fill(0);
for (let i = 0; i < s.length; i++) count[s.charCodeAt(i) - 97]++;
for (let i = 0; i < s.length; i++) {
    if (count[s.charCodeAt(i) - 97] === 1) return i;
}
return -1;`,
    java: r`int[] count = new int[26];
for (char c : s.toCharArray()) count[c - 'a']++;
for (int i = 0; i < s.length(); i++) {
    if (count[s.charAt(i) - 'a'] == 1) return i;
}
return -1;`,
    c: r`int count[26] = {0};
for (int i = 0; s[i] != '\0'; i++) count[s[i] - 'a']++;
for (int i = 0; s[i] != '\0'; i++) {
    if (count[s[i] - 'a'] == 1) return i;
}
return -1;`,
    cpp: r`int count[26] = {0};
for (char c : s) count[c - 'a']++;
for (int i = 0; i < (int)s.size(); i++) {
    if (count[s[i] - 'a'] == 1) return i;
}
return -1;`,
  },

  "move-zeroes": {
    explanation:
      "Keep a write position k. Copy every non-zero element to position k (in order) and advance k; afterwards fill the remaining positions with zeros. The non-zero elements keep their original order.",
    complexity: "O(n) time, O(1) extra space when done in place.",
    javascript: r`const result = nums.filter((x) => x !== 0);
while (result.length < nums.length) result.push(0);
return result;`,
    java: r`int[] result = new int[nums.length];
int k = 0;
for (int x : nums) {
    if (x != 0) result[k++] = x;
}
return result; // the rest is already 0`,
    c: r`int* result = calloc(numsSize > 0 ? numsSize : 1, sizeof(int));
int k = 0;
for (int i = 0; i < numsSize; i++) {
    if (nums[i] != 0) result[k++] = nums[i];
}
*returnSize = numsSize; // calloc already set the rest to 0
return result;`,
    cpp: r`int k = 0;
for (int x : nums) {
    if (x != 0) nums[k++] = x;
}
while (k < (int)nums.size()) nums[k++] = 0;
return nums;`,
  },

  "max-subarray": {
    explanation:
      "Kadane's algorithm: walk left to right keeping the best sum of a subarray that ends at the current element. That is either the element alone or the element added to the previous best-ending sum, whichever is larger. The answer is the largest such value seen.",
    complexity: "O(n) time, O(1) extra space.",
    javascript: r`let best = nums[0];
let current = 0;
for (const x of nums) {
    current = Math.max(x, current + x);
    best = Math.max(best, current);
}
return best;`,
    java: r`int best = nums[0], current = 0;
for (int x : nums) {
    current = Math.max(x, current + x);
    best = Math.max(best, current);
}
return best;`,
    c: r`int best = nums[0], current = 0;
for (int i = 0; i < numsSize; i++) {
    int x = nums[i];
    current = (current + x > x) ? current + x : x;
    if (current > best) best = current;
}
return best;`,
    cpp: r`int best = nums[0], current = 0;
for (int x : nums) {
    current = max(x, current + x);
    best = max(best, current);
}
return best;`,
  },

  "binary-search": {
    explanation:
      "Because the array is sorted, compare the target with the middle element: if it's equal you're done, if the middle is smaller the target can only be in the right half, otherwise only in the left half. Halve the search range each step until it is empty.",
    complexity: "O(log n) time, O(1) extra space.",
    javascript: r`let lo = 0;
let hi = nums.length - 1;
while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (nums[mid] === target) return mid;
    if (nums[mid] < target) lo = mid + 1;
    else hi = mid - 1;
}
return -1;`,
    java: r`int lo = 0, hi = nums.length - 1;
while (lo <= hi) {
    int mid = lo + (hi - lo) / 2;
    if (nums[mid] == target) return mid;
    if (nums[mid] < target) lo = mid + 1;
    else hi = mid - 1;
}
return -1;`,
    c: r`int lo = 0, hi = numsSize - 1;
while (lo <= hi) {
    int mid = lo + (hi - lo) / 2;
    if (nums[mid] == target) return mid;
    if (nums[mid] < target) lo = mid + 1;
    else hi = mid - 1;
}
return -1;`,
    cpp: r`int lo = 0, hi = (int)nums.size() - 1;
while (lo <= hi) {
    int mid = lo + (hi - lo) / 2;
    if (nums[mid] == target) return mid;
    if (nums[mid] < target) lo = mid + 1;
    else hi = mid - 1;
}
return -1;`,
  },

  "valid-parentheses": {
    explanation:
      "Use a stack. Push every opening bracket. For a closing bracket, the stack must not be empty and its top must be the matching opening bracket - pop it. At the end the string is valid only if the stack is empty (nothing left unclosed).",
    complexity: "O(n) time, O(n) extra space for the stack.",
    javascript: r`const stack = [];
const opening = { ")": "(", "]": "[", "}": "{" };
for (const c of s) {
    if (c === "(" || c === "[" || c === "{") stack.push(c);
    else if (stack.pop() !== opening[c]) return false;
}
return stack.length === 0;`,
    java: r`Deque<Character> stack = new ArrayDeque<>();
for (char c : s.toCharArray()) {
    if (c == '(' || c == '[' || c == '{') {
        stack.push(c);
    } else {
        if (stack.isEmpty()) return false;
        char open = stack.pop();
        if ((c == ')' && open != '(') || (c == ']' && open != '[') || (c == '}' && open != '{')) return false;
    }
}
return stack.isEmpty();`,
    c: r`int n = strlen(s);
char* stack = malloc(n + 1);
int top = 0;
for (int i = 0; i < n; i++) {
    char c = s[i];
    if (c == '(' || c == '[' || c == '{') {
        stack[top++] = c;
    } else {
        if (top == 0) return false;
        char open = stack[--top];
        if ((c == ')' && open != '(') || (c == ']' && open != '[') || (c == '}' && open != '{')) return false;
    }
}
return top == 0;`,
    cpp: r`stack<char> st;
for (char c : s) {
    if (c == '(' || c == '[' || c == '{') {
        st.push(c);
    } else {
        if (st.empty()) return false;
        char open = st.top();
        st.pop();
        if ((c == ')' && open != '(') || (c == ']' && open != '[') || (c == '}' && open != '{')) return false;
    }
}
return st.empty();`,
  },

  "string-compression": {
    explanation:
      "Scan the word in runs: from position i, move j forward while s[j] equals s[i]. The run is s[i] repeated (j - i) times, so append the character and the number j - i, then continue from j.",
    complexity: "O(n) time, O(n) extra space for the result.",
    javascript: r`let result = "";
let i = 0;
while (i < s.length) {
    let j = i;
    while (j < s.length && s[j] === s[i]) j++;
    result += s[i] + (j - i);
    i = j;
}
return result;`,
    java: r`StringBuilder result = new StringBuilder();
int i = 0;
while (i < s.length()) {
    int j = i;
    while (j < s.length() && s.charAt(j) == s.charAt(i)) j++;
    result.append(s.charAt(i)).append(j - i);
    i = j;
}
return result.toString();`,
    c: r`int n = strlen(s);
char* result = malloc(n * 12 + 1);
int k = 0, i = 0;
while (i < n) {
    int j = i;
    while (j < n && s[j] == s[i]) j++;
    k += sprintf(result + k, "%c%d", s[i], j - i);
    i = j;
}
result[k] = '\0';
return result;`,
    cpp: r`string result;
size_t i = 0;
while (i < s.size()) {
    size_t j = i;
    while (j < s.size() && s[j] == s[i]) j++;
    result += s[i];
    result += to_string(j - i);
    i = j;
}
return result;`,
  },

  "longest-unique-substring": {
    explanation:
      "Sliding window: keep a window [start, i] with no repeated letters and remember the last index of every letter. When s[i] was last seen inside the window, move start just past that position. The window length i - start + 1 at each step is a candidate answer.",
    complexity: "O(n) time, O(1) extra space (26 last positions).",
    javascript: r`const last = new Map();
let best = 0;
let start = 0;
for (let i = 0; i < s.length; i++) {
    if (last.has(s[i]) && last.get(s[i]) >= start) start = last.get(s[i]) + 1;
    last.set(s[i], i);
    best = Math.max(best, i - start + 1);
}
return best;`,
    java: r`int[] last = new int[26];
Arrays.fill(last, -1);
int best = 0, start = 0;
for (int i = 0; i < s.length(); i++) {
    int c = s.charAt(i) - 'a';
    if (last[c] >= start) start = last[c] + 1;
    last[c] = i;
    best = Math.max(best, i - start + 1);
}
return best;`,
    c: r`int last[26];
for (int k = 0; k < 26; k++) last[k] = -1;
int best = 0, start = 0;
for (int i = 0; s[i] != '\0'; i++) {
    int c = s[i] - 'a';
    if (last[c] >= start) start = last[c] + 1;
    last[c] = i;
    if (i - start + 1 > best) best = i - start + 1;
}
return best;`,
    cpp: r`vector<int> last(26, -1);
int best = 0, start = 0;
for (int i = 0; i < (int)s.size(); i++) {
    int c = s[i] - 'a';
    if (last[c] >= start) start = last[c] + 1;
    last[c] = i;
    best = max(best, i - start + 1);
}
return best;`,
  },

  "longest-increasing-subsequence": {
    explanation:
      "Dynamic programming: dp[i] is the length of the longest increasing subsequence that ends at element i. It is 1 on its own, or dp[j] + 1 for any earlier j with nums[j] < nums[i]. The answer is the largest dp[i]. (A faster O(n log n) method with binary search also exists.)",
    complexity: "O(n^2) time, O(n) extra space.",
    javascript: r`const dp = new Array(nums.length).fill(1);
let best = 1;
for (let i = 0; i < nums.length; i++) {
    for (let j = 0; j < i; j++) {
        if (nums[j] < nums[i]) dp[i] = Math.max(dp[i], dp[j] + 1);
    }
    best = Math.max(best, dp[i]);
}
return best;`,
    java: r`int n = nums.length;
int[] dp = new int[n];
int best = 1;
for (int i = 0; i < n; i++) {
    dp[i] = 1;
    for (int j = 0; j < i; j++) {
        if (nums[j] < nums[i]) dp[i] = Math.max(dp[i], dp[j] + 1);
    }
    best = Math.max(best, dp[i]);
}
return best;`,
    c: r`int* dp = malloc(sizeof(int) * numsSize);
int best = 1;
for (int i = 0; i < numsSize; i++) {
    dp[i] = 1;
    for (int j = 0; j < i; j++) {
        if (nums[j] < nums[i] && dp[j] + 1 > dp[i]) dp[i] = dp[j] + 1;
    }
    if (dp[i] > best) best = dp[i];
}
return best;`,
    cpp: r`int n = nums.size();
vector<int> dp(n, 1);
int best = 1;
for (int i = 0; i < n; i++) {
    for (int j = 0; j < i; j++) {
        if (nums[j] < nums[i]) dp[i] = max(dp[i], dp[j] + 1);
    }
    best = max(best, dp[i]);
}
return best;`,
  },

  "trapping-rain-water": {
    explanation:
      "Water above a bar = min(highest bar on its left, highest bar on its right) - its height. Two pointers do this in one pass: always move the side with the lower bar, because that side's maximum is what limits the water there. Add leftMax - height[left] (or rightMax - height[right]) as you go.",
    complexity: "O(n) time, O(1) extra space.",
    javascript: r`let left = 0;
let right = height.length - 1;
let leftMax = 0;
let rightMax = 0;
let water = 0;
while (left < right) {
    if (height[left] < height[right]) {
        leftMax = Math.max(leftMax, height[left]);
        water += leftMax - height[left];
        left++;
    } else {
        rightMax = Math.max(rightMax, height[right]);
        water += rightMax - height[right];
        right--;
    }
}
return water;`,
    java: r`int left = 0, right = height.length - 1;
int leftMax = 0, rightMax = 0, water = 0;
while (left < right) {
    if (height[left] < height[right]) {
        leftMax = Math.max(leftMax, height[left]);
        water += leftMax - height[left];
        left++;
    } else {
        rightMax = Math.max(rightMax, height[right]);
        water += rightMax - height[right];
        right--;
    }
}
return water;`,
    c: r`int left = 0, right = heightSize - 1;
int leftMax = 0, rightMax = 0, water = 0;
while (left < right) {
    if (height[left] < height[right]) {
        if (height[left] > leftMax) leftMax = height[left];
        water += leftMax - height[left];
        left++;
    } else {
        if (height[right] > rightMax) rightMax = height[right];
        water += rightMax - height[right];
        right--;
    }
}
return water;`,
    cpp: r`int left = 0, right = (int)height.size() - 1;
int leftMax = 0, rightMax = 0, water = 0;
while (left < right) {
    if (height[left] < height[right]) {
        leftMax = max(leftMax, height[left]);
        water += leftMax - height[left];
        left++;
    } else {
        rightMax = max(rightMax, height[right]);
        water += rightMax - height[right];
        right--;
    }
}
return water;`,
  },

  "coin-change": {
    explanation:
      "Dynamic programming: dp[a] is the fewest coins that make amount a. dp[0] = 0, and for every a, try each coin c <= a: dp[a] = min(dp[a], dp[a - c] + 1). Start every other entry at an impossible value (amount + 1); if dp[amount] is still impossible, return -1. Greedy (always take the biggest coin) does not work in general.",
    complexity: "O(amount x number of coins) time, O(amount) extra space.",
    javascript: r`const dp = new Array(amount + 1).fill(amount + 1);
dp[0] = 0;
for (let a = 1; a <= amount; a++) {
    for (const c of coins) {
        if (c <= a) dp[a] = Math.min(dp[a], dp[a - c] + 1);
    }
}
return dp[amount] > amount ? -1 : dp[amount];`,
    java: r`int[] dp = new int[amount + 1];
Arrays.fill(dp, amount + 1);
dp[0] = 0;
for (int a = 1; a <= amount; a++) {
    for (int c : coins) {
        if (c <= a) dp[a] = Math.min(dp[a], dp[a - c] + 1);
    }
}
return dp[amount] > amount ? -1 : dp[amount];`,
    c: r`int* dp = malloc(sizeof(int) * (amount + 1));
dp[0] = 0;
for (int a = 1; a <= amount; a++) {
    dp[a] = amount + 1;
    for (int i = 0; i < coinsSize; i++) {
        if (coins[i] <= a && dp[a - coins[i]] + 1 < dp[a]) dp[a] = dp[a - coins[i]] + 1;
    }
}
return dp[amount] > amount ? -1 : dp[amount];`,
    cpp: r`vector<int> dp(amount + 1, amount + 1);
dp[0] = 0;
for (int a = 1; a <= amount; a++) {
    for (int c : coins) {
        if (c <= a) dp[a] = min(dp[a], dp[a - c] + 1);
    }
}
return dp[amount] > amount ? -1 : dp[amount];`,
  },

  "edit-distance": {
    explanation:
      "Dynamic programming on prefixes: dp[i][j] is the fewest edits to turn the first i letters of word1 into the first j letters of word2. Turning i letters into nothing takes i deletions (and j insertions the other way). If the current letters match, dp[i][j] = dp[i-1][j-1]; otherwise it is 1 + the smallest of replace (dp[i-1][j-1]), delete (dp[i-1][j]) and insert (dp[i][j-1]).",
    complexity: "O(m x n) time and space.",
    javascript: r`const m = word1.length;
const n = word2.length;
const dp = [];
for (let i = 0; i <= m; i++) {
    dp.push(new Array(n + 1).fill(0));
    dp[i][0] = i;
}
for (let j = 0; j <= n; j++) dp[0][j] = j;
for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
        if (word1[i - 1] === word2[j - 1]) dp[i][j] = dp[i - 1][j - 1];
        else dp[i][j] = 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
    }
}
return dp[m][n];`,
    java: r`int m = word1.length(), n = word2.length();
int[][] dp = new int[m + 1][n + 1];
for (int i = 0; i <= m; i++) dp[i][0] = i;
for (int j = 0; j <= n; j++) dp[0][j] = j;
for (int i = 1; i <= m; i++) {
    for (int j = 1; j <= n; j++) {
        if (word1.charAt(i - 1) == word2.charAt(j - 1)) dp[i][j] = dp[i - 1][j - 1];
        else dp[i][j] = 1 + Math.min(dp[i - 1][j - 1], Math.min(dp[i - 1][j], dp[i][j - 1]));
    }
}
return dp[m][n];`,
    c: r`int m = strlen(word1), n = strlen(word2);
int* dp = malloc(sizeof(int) * (m + 1) * (n + 1)); // dp[i][j] is dp[i * (n + 1) + j]
for (int i = 0; i <= m; i++) dp[i * (n + 1)] = i;
for (int j = 0; j <= n; j++) dp[j] = j;
for (int i = 1; i <= m; i++) {
    for (int j = 1; j <= n; j++) {
        int fromReplace = dp[(i - 1) * (n + 1) + (j - 1)];
        int fromDelete = dp[(i - 1) * (n + 1) + j];
        int fromInsert = dp[i * (n + 1) + (j - 1)];
        if (word1[i - 1] == word2[j - 1]) {
            dp[i * (n + 1) + j] = fromReplace;
        } else {
            int best = fromReplace < fromDelete ? fromReplace : fromDelete;
            if (fromInsert < best) best = fromInsert;
            dp[i * (n + 1) + j] = best + 1;
        }
    }
}
return dp[m * (n + 1) + n];`,
    cpp: r`int m = word1.size(), n = word2.size();
vector<vector<int>> dp(m + 1, vector<int>(n + 1));
for (int i = 0; i <= m; i++) dp[i][0] = i;
for (int j = 0; j <= n; j++) dp[0][j] = j;
for (int i = 1; i <= m; i++) {
    for (int j = 1; j <= n; j++) {
        if (word1[i - 1] == word2[j - 1]) dp[i][j] = dp[i - 1][j - 1];
        else dp[i][j] = 1 + min({dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]});
    }
}
return dp[m][n];`,
  },
};
