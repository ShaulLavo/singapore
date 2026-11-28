import { SQL_FIXTURE } from './sql'

export const NATIVE_FIXTURES = [
  { id: 'sql', text: SQL_FIXTURE, captures: ['keyword', 'number', 'string', 'comment'] },
  {
    id: 'javascript',
    text: 'const greet = (name) => `Hi ${name}`; // 🪐\n',
    captures: ['keyword.declaration', 'string', 'comment'],
  },
  {
    id: 'typescript',
    text: 'const n: number = <number>value; // 🪐\n',
    captures: ['keyword.declaration', 'type.builtin', 'comment'],
  },
  {
    id: 'tsx',
    text: 'const node = <div><Card title="hello">{name}</Card></div>; // 🪐\n',
    captures: ['tag', 'string', 'comment'],
  },
  {
    id: 'html',
    text: '<!-- 🪐 --><div title="hello">World</div>\n',
    captures: ['tag', 'attribute', 'string', 'comment'],
  },
  {
    id: 'css',
    text: '/* 🪐 */ h1 { color: red; content: "hi"; }\n',
    captures: ['property', 'string', 'comment'],
  },
  {
    id: 'json',
    text: '{"message": "hello\\n🪐", "count": 42}\n',
    captures: ['string', 'string.escape', 'number'],
  },
  { id: 'markdown', text: '# Title 🪐\n\n**bold** and `code`\n', captures: ['text.title'] },
  {
    id: 'astro',
    text: '---\nconst title = "🪐"\n---\n<!-- note --><Card title={title}>{title}</Card>\n',
    captures: ['tag', 'attribute', 'comment'],
  },
  {
    id: 'python',
    text: '# 🪐\ndef greet(name):\n    return "hello"\n',
    captures: ['keyword', 'function', 'string', 'comment'],
  },
  {
    id: 'shellscript',
    text: '# 🪐\nprintf "hello"\n',
    captures: ['function', 'string', 'comment'],
  },
  {
    id: 'rust',
    text: '// 🪐\nfn main() { let name = "hello"; }\n',
    captures: ['keyword', 'function', 'string', 'comment'],
  },
  {
    id: 'go',
    text: 'package main\n// 🪐\nfunc main() { println("hello") }\n',
    captures: ['keyword', 'function', 'string', 'comment'],
  },
  {
    id: 'yaml',
    text: '# 🪐\nname: "hello"\nenabled: true\n',
    captures: ['property', 'string', 'constant.builtin', 'comment'],
  },
  {
    id: 'toml',
    text: '# 🪐\nname = "hello"\nenabled = true\n',
    captures: ['property', 'string', 'constant.builtin', 'comment'],
  },
  {
    id: 'c',
    text: '// 🪐\nint main() { return 42; }\n',
    captures: ['type', 'function', 'number', 'comment'],
  },
  {
    id: 'cpp',
    text: '// 🪐\nclass Box {};\nint main() { return 42; }\n',
    captures: ['type', 'function', 'number', 'comment'],
  },
  {
    id: 'csharp',
    text: '// 🪐\nclass Box { string name = "hello"; }\n',
    captures: ['keyword', 'type', 'string', 'comment'],
  },
  {
    id: 'java',
    text: '// 🪐\nclass Box { String name = "hello"; }\n',
    captures: ['keyword', 'type', 'string', 'comment'],
  },
  {
    id: 'php',
    text: '<?php\n// 🪐\nfunction greet() { return "hello"; }\n',
    captures: ['keyword', 'function', 'string', 'comment'],
  },
  {
    id: 'lua',
    text: '-- 🪐\nlocal function greet(name) return "hello" end\n',
    captures: ['keyword', 'function', 'string', 'comment'],
  },
  {
    id: 'svelte',
    text: '<!-- 🪐 --><script>let name = "hi";</script><h1>{name}</h1><style>h1 { color: red }</style>\n',
    captures: ['tag', 'comment'],
  },
  {
    id: 'bibtex',
    text: '% 🪐\n@article{knuth1984,\n  author = "Donald Knuth",\n  year = 1984\n}\n',
    captures: ['keyword', 'attribute', 'string', 'number', 'comment'],
  },
  {
    id: 'clojure',
    text: '; 🪐\n(defn greet [name] (str "hello " name 42))\n',
    captures: ['string', 'number', 'comment'],
  },
  {
    id: 'dart',
    text: '// 🪐\nint greet(String name) { return 42; }\n',
    captures: ['type.builtin', 'function', 'number', 'comment'],
  },
  {
    id: 'diff',
    text: '# 🪐\n--- a/file.txt\n+++ b/file.txt\n@@ -1,1 +1,1 @@\n-old\n+new\n',
    captures: ['diff.plus', 'diff.minus', 'attribute', 'comment'],
  },
  {
    id: 'dockerfile',
    text: '# 🪐\nFROM node:22-alpine\nENV APP="hello"\nRUN echo "hello"\n',
    captures: ['keyword', 'string', 'comment'],
  },
  {
    id: 'elixir',
    text: '# 🪐\ndefmodule Demo do\n  def greet(name), do: "hello"\nend\n',
    captures: ['keyword', 'string', 'comment'],
  },
  {
    id: 'fsharp',
    text: '// 🪐\nlet greet name = "hello"\nlet count = 42\n',
    captures: ['keyword.function', 'function', 'string', 'number', 'comment'],
  },
  {
    id: 'fsharp-signature',
    text: '// 🪐\nmodule Demo\nval greet: name: string -> string\n',
    captures: ['keyword', 'namespace', 'type.builtin', 'variable.parameter', 'comment'],
  },
  {
    id: 'gleam',
    text: '// 🪐\npub fn greet() -> String { "hello" }\n',
    captures: ['keyword', 'function', 'type', 'string', 'comment'],
  },
  {
    id: 'graphql',
    text: '# 🪐\ntype User {\n  id: ID!\n  name: String\n}\n',
    captures: ['keyword', 'type', 'property', 'comment'],
  },
  {
    id: 'haskell',
    text: '-- 🪐\nmodule Main where\ngreet :: String -> String\ngreet name = "hello"\n',
    captures: ['keyword', 'type', 'string', 'comment'],
  },
  {
    id: 'ini',
    text: '; 🪐\n[section]\nname = hello\n',
    captures: ['type', 'property', 'comment'],
  },
  {
    id: 'jsonc',
    text: '{\n  // 🪐\n  "name": "hello",\n  "count": 42,\n}\n',
    captures: ['string', 'constant.numeric', 'comment'],
  },
  {
    id: 'julia',
    text: '# 🪐\nfunction greet(name::String)\n  return "hello"\nend\n',
    captures: ['keyword.function', 'type.builtin', 'string', 'comment'],
  },
  {
    id: 'kotlin',
    text: '// 🪐\nfun greet(name: String): String {\n  return "hello"\n}\n',
    captures: ['keyword.function', 'function', 'type.builtin', 'string', 'comment'],
  },
  {
    id: 'latex',
    text: '% 🪐\n\\section{Title}\n\\textbf{bold}\n',
    captures: ['function', 'text.title', 'comment'],
  },
  {
    id: 'makefile',
    text: '# 🪐\nNAME := hello\nall:\n\techo $(NAME)\n',
    captures: ['constant', 'constant.macro', 'string', 'comment'],
  },
  {
    id: 'nix',
    text: '# 🪐\nlet name = "hello"; in { count = 42; greeting = name; }\n',
    captures: ['keyword', 'string', 'number', 'comment'],
  },
  {
    id: 'objective-c',
    text: '// 🪐\n@interface Box : NSObject\n- (int)count;\n@end\n',
    captures: ['keyword', 'type', 'function.method', 'comment'],
  },
  {
    id: 'objective-cpp',
    text: '// 🪐\nnamespace demo {\n  template <typename T>\n  class Holder { T value; };\n}\n@interface Box : NSObject\n- (int)count;\n@end\n',
    captures: ['keyword', 'namespace', 'type.definition', 'function.method', 'comment'],
  },
  {
    id: 'ocaml',
    text: '(* 🪐 *)\nlet greet name = "hello"\nlet count = 42\n',
    captures: ['keyword', 'string', 'number', 'comment'],
  },
  {
    id: 'ocaml-interface',
    text: '(* 🪐 *)\nval greet : string -> string\n',
    captures: ['keyword', 'type', 'comment'],
  },
  {
    id: 'powershell',
    text: '# 🪐\nfunction Get-Greeting {\n  $msg = "hello"\n  return $msg\n}\n',
    captures: ['keyword', 'string', 'comment'],
  },
  {
    id: 'prisma',
    text: '// 🪐\nmodel User {\n  id Int @id\n  name String\n}\n',
    captures: ['keyword', 'type', 'comment'],
  },
  {
    id: 'r',
    text: '# 🪐\ngreet <- function(name) {\n  return("hello")\n}\n',
    captures: ['keyword.function', 'string', 'comment'],
  },
  {
    id: 'ruby',
    text: '# 🪐\ndef greet(name)\n  return "hello"\nend\n',
    captures: ['keyword', 'function.method', 'string', 'comment'],
  },
  {
    id: 'scala',
    text: '// 🪐\nobject Main {\n  def greet(name: String): String = "hello"\n}\n',
    captures: ['keyword', 'function', 'type', 'string', 'comment'],
  },
  {
    id: 'scss',
    text: '// 🪐\n@use "sass:math" as math;\n@use "theme" with ($accent: red,);\n@use "fonts" with ($font: Arial sans-serif);\n@forward "theme" with ($colors: (primary:1, secondary:#fff));\n@forward "theme" hide $accent;\ntheme.$accent: red;\n$colors: (primary:1, secondary:#fff);\n$accent: #3b82f6 !default;\n@mixin pill($pad: 8px) {\n  padding: $pad;\n}\n@if $x and not $y {\n  @while $n > 0 and not $done { $n: $n - 1; }\n}\n@for $i from 1 to 3 {\n  .col-#{$i} { width: math.div(8px, 2); }\n}\n@for $i from 1 through 3 {\n  .row-#{$i} { margin: $i * 4px; }\n}\n#hero, .card {\n  @extend %base !optional;\n  @extend .one, .two !optional;\n  @include pill(12px);\n  @include theme.reset( );\n  @include theme.reset(\n    red,\n  );\n  background: url(/assets/icon.svg);\n  mask-image: url(icon.svg#mask);\n  border-image: url(#{$asset}/icon.svg);\n  cursor: url(//cdn.example.com/icon.svg), auto;\n  list-style-image: url(data:image/svg+xml,%3Csvg%3E);\n  border-color: color.adjust(red, $lightness: -10%);\n  a::before { content: "hi"; }\n  color: red// quiet\n  ;\n  outline-color: design-tokens.$accent;\n}\n',
    captures: [
      'comment',
      'variable',
      'keyword',
      'operator',
      'function',
      'function.builtin',
      'property',
      'attribute',
      'constant',
      'string',
      'number',
    ],
  },
  {
    id: 'swift',
    text: '// 🪐\nfunc greet(name: String) -> String {\n  return "hello"\n}\n',
    captures: ['keyword.function', 'string', 'comment'],
  },
  {
    id: 'terraform',
    text: '# 🪐\nresource "aws_s3_bucket" "demo" {\n  bucket = "hello"\n  force_destroy = true\n}\n',
    captures: ['keyword', 'string', 'constant.builtin', 'comment'],
  },
  {
    id: 'typst',
    text: '// 🪐\n= Heading\n#let count = 42\n*bold* and "hello"\n',
    captures: ['text.title', 'keyword.storage.type', 'constant.numeric', 'text.strong', 'comment'],
  },
  {
    id: 'vue',
    text: '<!-- 🪐 --><template><h1>{{ msg }}</h1></template><script lang="ts">const msg = "hi"</script><style>h1 { color: red }</style>\n',
    captures: ['tag', 'comment'],
  },
  {
    id: 'xml',
    text: '<!-- 🪐 --><root attr="hello"><item>42</item></root>\n',
    captures: ['tag', 'string', 'comment'],
  },
  {
    id: 'zig',
    text: '// 🪐\npub fn greet() u32 {\n    return 42;\n}\n',
    captures: ['keyword.function', 'function', 'type.builtin', 'number', 'comment'],
  },
] satisfies readonly { id: string; text: string; captures: readonly string[] }[]
