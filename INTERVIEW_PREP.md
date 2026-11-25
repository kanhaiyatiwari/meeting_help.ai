# Interview Prep — Full Stack Engineer @ BrandSmashers Tech

**Role:** Full Stack Engineer · Bhopal (Office) · 0–2 yrs · 5–7 LPA · 3 rounds · 1 vacancy
**Stack asked:** Core Java, OOP, DSA, HTML/CSS, JavaScript, React, Redux, SQL, Spring, Problem Solving, Communication

---

## Likely round structure (0–2 yr full stack)
1. **Round 1 — DSA / coding + core fundamentals** (arrays, strings, logic; Java or JS).
2. **Round 2 — Tech stack deep dive** (Java + Spring on backend, React + Redux on frontend, SQL).
3. **Round 3 — HR / managerial** (self-intro, projects, communication, why this company, salary).

Prepare a crisp **2-minute self-introduction** and **one project you can explain end-to-end** (frontend → API → DB).

---

## 1. Self-introduction (say this out loud 3–4 times)
> "I'm [Name], a fresher/early-career full-stack developer from [city]. On the frontend I work with React and Redux, HTML and CSS; on the backend I use Core Java and Spring Boot with SQL databases. I enjoy solving problems — I regularly practice DSA. In my project [X], I built [feature] where the React frontend called a Spring Boot REST API that stored data in MySQL. I'm looking to grow as a full-stack engineer and BrandSmashers' work on [product/service] fits exactly what I want to do."

Keep a **project story** ready: problem → what you built → tech used → your role → result.

---

## 2. Core Java — top questions
- **JDK vs JRE vs JVM:** JVM runs bytecode; JRE = JVM + libraries (to run); JDK = JRE + compiler/tools (to develop).
- **`==` vs `.equals()`:** `==` compares references; `.equals()` compares values (override for custom classes).
- **String vs StringBuilder vs StringBuffer:** String is immutable; StringBuilder is mutable & fast (not thread-safe); StringBuffer is mutable & thread-safe (slower).
- **Why String immutable:** security, caching in String pool, thread-safety, hashcode caching.
- **final, finally, finalize:** `final` = constant/no-override/no-inherit; `finally` = always-run block; `finalize()` = old GC hook (deprecated).
- **Checked vs unchecked exceptions:** checked = compile-time (IOException); unchecked = runtime (NullPointer, ArrayIndexOutOfBounds).
- **ArrayList vs LinkedList:** ArrayList = dynamic array, fast random access O(1); LinkedList = fast insert/delete at ends.
- **HashMap vs HashTable:** HashMap not synchronized, allows one null key; HashTable synchronized, no null.
- **HashMap internal:** array of buckets; hashCode → index; collisions chained (linked list → tree after 8 in Java 8+).
- **Collections:** List (ordered, duplicates), Set (unique), Map (key-value). Know ArrayList, HashSet, HashMap.
- **Java 8:** lambda `(a,b) -> a+b`, Streams (`list.stream().filter().map().collect()`), functional interfaces, Optional.
- **static keyword:** belongs to class not object; shared across instances.

## 3. OOP (Object-Oriented Design) — top questions
- **4 pillars:**
  - **Encapsulation** — private fields + public getters/setters (data hiding).
  - **Inheritance** — child reuses parent (`extends`); IS-A relationship.
  - **Polymorphism** — overloading (compile-time, same name diff params) vs overriding (runtime, child redefines parent method).
  - **Abstraction** — hide implementation; abstract class & interface.
- **Abstract class vs Interface:** abstract class can have state + constructors + partial implementation (single inheritance); interface = pure contract, multiple inheritance, default/static methods (Java 8+).
- **Overloading vs Overriding:** overloading = same method name, different parameters, same class; overriding = same signature, subclass changes behaviour.
- Be ready to **design a simple class model** (e.g. "model a Library / Bank account") — show classes, fields, relationships.

## 4. DSA / Problem solving — what to revise
- **Arrays/Strings:** reverse, max/min, two-sum (HashMap O(n)), remove duplicates, anagram check, palindrome.
- **Searching/Sorting:** binary search O(log n); know bubble/insertion idea + that real code uses `Collections.sort`/`Arrays.sort` (O(n log n)).
- **HashMap pattern:** frequency count, two-sum, first non-repeating char.
- **Two pointers / sliding window:** longest substring without repeat, pair with given sum in sorted array.
- **Recursion basics:** factorial, Fibonacci, reverse string.
- **Big-O:** be able to state time/space of your solution. Always say your approach out loud BEFORE coding.
- **Linked list basics:** reverse a linked list, detect cycle (slow/fast pointers).

**Interview tip:** speak your logic → confirm input/edge cases → write code → dry-run with an example.

## 5. JavaScript — top questions
- **var vs let vs const:** `var` function-scoped + hoisted; `let`/`const` block-scoped; `const` no reassignment.
- **== vs ===:** `==` type-coerces; `===` strict (type + value). Always prefer `===`.
- **Closures:** a function remembering variables from its outer scope even after it returns.
- **Hoisting:** declarations moved to top; `var` undefined, `let`/`const` in temporal dead zone.
- **Event loop / async:** call stack + callback queue; `setTimeout`, Promises, `async/await`.
- **Promise vs callback:** Promise handles async cleanly (`.then/.catch`); `async/await` is syntactic sugar.
- **map/filter/reduce:** `map` transforms, `filter` selects, `reduce` accumulates.
- **`this` keyword:** depends on how a function is called; arrow functions don't bind their own `this`.

## 6. React — top questions
- **What is React:** component-based JS library for building UIs; virtual DOM for efficient updates.
- **Components:** functional (preferred, with hooks) vs class.
- **Props vs State:** props = passed in, read-only; state = internal, changeable (`useState`).
- **Hooks:** `useState` (state), `useEffect` (side effects / lifecycle), `useContext`, `useRef`.
- **useEffect:** runs after render; dependency array controls when (`[]` = once on mount).
- **Virtual DOM:** React diffs a lightweight copy and updates only what changed (reconciliation).
- **Keys in lists:** unique id so React tracks items efficiently.
- **Controlled component:** form input value controlled by React state.
- **Lifting state up:** move shared state to the nearest common parent.

## 7. Redux — top questions
- **Why Redux:** central store for shared/global state across many components (avoids prop-drilling).
- **Core concepts:**
  - **Store** — single source of truth (the whole app state).
  - **Action** — plain object `{ type, payload }` describing what happened.
  - **Reducer** — pure function `(state, action) => newState`.
  - **Dispatch** — sends an action to the store.
- **Flow:** UI → `dispatch(action)` → reducer → new state → UI re-renders.
- **Redux Toolkit:** modern standard — `createSlice`, `configureStore` (less boilerplate).
- **Redux vs useState/Context:** useState for local; Redux for large shared state.

## 8. SQL — top questions
- **Joins:** INNER (match both), LEFT (all left + matched right), RIGHT, FULL.
- **WHERE vs HAVING:** WHERE filters rows before grouping; HAVING filters after `GROUP BY`.
- **Primary vs Foreign key:** PK = unique row id; FK = reference to another table's PK.
- **GROUP BY + aggregates:** COUNT, SUM, AVG, MAX, MIN.
- **DELETE vs TRUNCATE vs DROP:** DELETE removes rows (can WHERE, rollback); TRUNCATE removes all rows fast; DROP removes the table.
- **Normalization:** organize data to reduce redundancy (1NF, 2NF, 3NF).
- **Index:** speeds up reads on a column; slows writes.
- **Practice query:** "2nd highest salary":
  ```sql
  SELECT MAX(salary) FROM employees
  WHERE salary < (SELECT MAX(salary) FROM employees);
  ```

## 9. Spring / Spring Boot — top questions
- **Spring Boot vs Spring:** Boot = auto-configuration + embedded server + starters → run fast with minimal config.
- **Dependency Injection (DI) / IoC:** Spring creates and injects objects (beans) instead of you using `new`; loose coupling.
- **Annotations to know:**
  - `@SpringBootApplication` — entry point.
  - `@RestController` — REST endpoints; `@Controller` + `@ResponseBody`.
  - `@RequestMapping` / `@GetMapping` / `@PostMapping` / `@PutMapping` / `@DeleteMapping`.
  - `@Autowired` — inject a bean.
  - `@Service`, `@Repository`, `@Component` — stereotype beans.
  - `@Entity`, `@Id` — JPA mapping.
- **Layers:** Controller → Service → Repository → Database.
- **REST API basics:** HTTP verbs (GET/POST/PUT/DELETE), status codes (200, 201, 400, 404, 500), JSON.
- **Spring Data JPA:** `JpaRepository` gives CRUD without writing SQL.
- **How a request flows:** client → Controller → Service (logic) → Repository → DB → response back.

## 10. HTML / CSS — quick hits
- **Semantic HTML:** `<header> <nav> <main> <section> <footer>` — meaning + accessibility + SEO.
- **Block vs inline:** block takes full width (`div`, `p`); inline flows in line (`span`, `a`).
- **Box model:** content → padding → border → margin.
- **Flexbox vs Grid:** Flexbox = 1D (row/column); Grid = 2D (rows + columns).
- **Position:** static, relative, absolute, fixed, sticky.
- **Responsive:** media queries, relative units (%, rem, vw), mobile-first.
- **id vs class:** id unique (`#`), class reusable (`.`).

---

## 11. HR round — be ready for
- "Tell me about yourself." (use the intro above)
- "Why do you want to join BrandSmashers?" → growth, full-stack work, learning culture, Bhopal location suits me.
- "Your strengths/weakness?" → strength: quick learner + problem solver; weakness: pick a real one + how you're improving.
- "Where do you see yourself in 2–3 years?" → strong full-stack engineer owning features end-to-end.
- "Are you okay with office/Bhopal/working hours?" → yes, clearly.
- **Salary (5–7 LPA band):** "I'm open and flexible; given the range you've mentioned, I'm comfortable within it and happy to discuss what fits the role."
- **Ask them 1–2 questions:** "What does the tech stack and a typical day look like?" / "What would success in the first 3 months look like?"

---

## 12. Last-hour checklist
- [ ] Say self-intro out loud twice.
- [ ] Revise: OOP 4 pillars, Java collections, React hooks, Redux flow, SQL joins, Spring annotations.
- [ ] Re-solve: two-sum, reverse string, palindrome, 2nd-highest-salary SQL.
- [ ] One project you can explain front-to-back.
- [ ] Resume copy ready; be honest about what you know.
- [ ] If stuck in interview: **think out loud**, state your approach — they value problem-solving over a perfect answer.

**Mindset:** They're hiring for 0–2 yrs — they expect fundamentals + clear thinking + willingness to learn, not senior-level depth. Stay calm, explain your reasoning, and it's fine to say "I'm not sure, but I'd approach it like this…"

Good luck! 🚀
