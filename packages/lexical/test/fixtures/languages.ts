/** Real syntax for each optional scanner. The browser tests use the shipped grammar as the reference. */
export const samples = [
  {
    language: 'rust',
    file: 'queue.rs',
    text: `use std::vec::Vec;

cases! {
    first: (1, 2),
    second: (3, 4),
}

#[doc = "The ] marker closes a slot"]
#[derive(Debug)]
pub struct Queue<'a> {
    name: &'a str,
    items: &'a [String],
    size: usize,
}
impl<'a> Queue<'a> {
    pub fn capacity(&self, extra: usize) -> usize {
        let note = r#"slot "free""#;
        /* outer /* still a comment */ done */
        println!("{} {}", self.name, note);
        log::debug!("capacity");
        if !(self.size > 0 && extra > 0) { return 0; }
        self.size + extra + 1
    }
}`,
  },
  {
    language: 'python',
    file: 'lookup.py',
    text: `from collections import Counter

@cache
@mark(ENABLED)
def lookup(name: str, items: list[str]) -> str:
    """Find a label.
    Return the first matching label.
    """
    counts = Counter(items)
    if name not in counts:
        return f"unknown {name}"
    return str(counts[name])  # user label`,
  },
  {
    language: 'c',
    file: 'point.c',
    text: `#include <stdio.h>
#define SCALE(x) ((x) * 2)
struct Point { int x; int y; };
int multiply(int a, int b) { int product = a * b; return product; }

int print_point(const struct Point *p) {
    /* UTF-16 test 🐢 */
    printf("x = %d", p->x);
    return p->y + 1;
}`,
  },
  {
    language: 'cpp',
    file: 'point.hpp',
    text: `#include <chrono>
#include <vector>
template <typename T>
class List {
 public:
  T first() const { return values[0]; }
 private:
  std::vector<T> values;
};
int main() {
  auto now = std::chrono::steady_clock::now();
  auto message = R"tag(line "one"
line two)tag";
  return 0;
}`,
  },
  {
    language: 'zig',
    file: 'writer.zig',
    text: String.raw`const std = @import("std");
const Point = struct { x: i32, y: i32 };
pub fn show(x: i32) void {
    const p = Point{ .x = x, .y = 0 };
    const label =
        \\first
        \\second
    ;
    std.debug.print("{s}: {d}", .{ label, p.x });
}`,
  },
  {
    language: 'go',
    file: 'display.go',
    text: 'package main\n\nimport "fmt"\n\ntype Item struct {\n\tName string\n\tdata map[Key]Value\n}\nfunc (i *Item) Show(n int) error {\n\tfmt.Println(`item:`, i.Name, n)\n\treturn nil\n}\n',
  },
  {
    language: 'java',
    file: 'Row.java',
    text: `package demo;
public class Row {
    private final String label;
    public Row(String text) { this.label = text; }
    @Override
    public String toString() { return label.trim(); }
}`,
  },
  {
    language: 'csharp',
    file: 'Reader.cs',
    text: `using System;
namespace Demo {
    public class Reader {
        public Item GetItem(Item input) => input;
#if DEBUG
        public Task<Item> Load(Item item) { return Task.FromResult(item); }
#endif
        public int Read(string name) {
            var caption = @"item ""one""
item two";
            Console.WriteLine(caption);
            return 42;
        }
    }
}`,
  },
  {
    language: 'css',
    file: 'layout.css',
    text: `/* Theme */
.card:hover {
  --scale: 1.25;
  padding: 0.5rem 12px;
  color: #3870af;
  transform:scale(var(--scale));
}`,
  },
  {
    language: 'json',
    file: 'data.json',
    text: '{"label":"café 🎉", "active": true, "points": [-3, 1.7e2, 0], "next": null}',
  },
  {
    language: 'jsonc',
    file: 'options.jsonc',
    text: '{\n  // Editor options\n  "indent": 2,\n  "wrap": true,\n  "label": "test",\n}',
  },
] as const
