; Highlight queries for @tree-sitter-grammars/tree-sitter-kotlin@1.1.0.

(identifier) @variable

((identifier) @constant.builtin
  (#any-of? @constant.builtin "true" "false" "null"))

((identifier) @variable.builtin
  (#any-of? @variable.builtin "it" "field"))

[
  (this_expression)
  (super_expression)
] @variable.builtin

(package_header
  (qualified_identifier) @namespace)

(import
  "import" @keyword.import
  (qualified_identifier) @namespace)

(label) @label

; Types and declarations

(class_declaration
  name: (identifier) @type.definition)

(object_declaration
  name: (identifier) @type.definition)

(type_alias
  "typealias" @keyword.declaration
  type: (identifier) @type.definition)

(user_type
  (identifier) @type)

((user_type
  (identifier) @type.builtin)
  (#any-of? @type.builtin
    "Any" "Array" "Boolean" "Byte" "Char" "Double" "Float" "Int" "List"
    "Long" "Map" "MutableList" "MutableMap" "MutableSet" "Nothing" "Number"
    "Set" "Short" "String" "UByte" "UInt" "ULong" "UShort" "Unit"))

(enum_entry
  (identifier) @constant)

(class_parameter
  (identifier) @property)

(class_body
  (property_declaration
    (variable_declaration
      (identifier) @property)))

(navigation_expression
  (_)
  (identifier) @property)

; Functions and parameters

(function_declaration
  name: (identifier) @function)

(getter
  "get" @function.builtin)

(setter
  "set" @function.builtin)

(secondary_constructor
  "constructor" @constructor)

(anonymous_initializer
  "init" @constructor)

(constructor_invocation
  (user_type
    (identifier) @constructor))

(parameter
  (identifier) @variable.parameter)

(lambda_parameters
  (variable_declaration
    (identifier) @variable.parameter))

(call_expression
  .
  (identifier) @function.call)

(call_expression
  (navigation_expression
    (_)
    (identifier) @function.method))

((call_expression
  .
  (identifier) @function.builtin)
  (#any-of? @function.builtin
    "TODO" "arrayOf" "assert" "check" "checkNotNull" "emptyList" "emptyMap"
    "emptySet" "error" "lazy" "listOf" "mapOf" "mutableListOf" "mutableMapOf"
    "mutableSetOf" "print" "println" "repeat" "require" "requireNotNull"
    "run" "runCatching" "setOf" "synchronized" "with"))

; Annotations

(annotation
  "@" @attribute)

(annotation
  (user_type
    (identifier) @attribute))

(annotation
  (constructor_invocation
    (user_type
      (identifier) @attribute)))

(file_annotation
  "@" @attribute
  "file" @attribute)

; Keywords

[
  (class_modifier)
  (member_modifier)
  (function_modifier)
  (property_modifier)
  (platform_modifier)
  (variance_modifier)
  (parameter_modifier)
  (visibility_modifier)
  (reification_modifier)
  (inheritance_modifier)
] @keyword.modifier

[
  "val"
  "var"
  "enum"
  "class"
  "object"
  "interface"
  "companion"
  "package"
  "by"
  "where"
  "delegate"
] @keyword.declaration

"fun" @keyword.function

[
  "return"
  "return@"
] @keyword.control

[
  "if"
  "else"
  "when"
  "for"
  "do"
  "while"
  "try"
  "catch"
  "throw"
  "finally"
] @keyword.control

; Literals and comments

[
  (line_comment)
  (block_comment)
  (shebang)
] @comment

[
  (number_literal)
  (float_literal)
] @number

(character_literal) @constant.character

[
  (string_literal)
  (multiline_string_literal)
] @string

(escape_sequence) @string.escape

(interpolation
  "${" @punctuation.special
  "}" @punctuation.special)

(interpolation
  "$" @punctuation.special)

; Operators and punctuation

[
  "!"
  "!="
  "!=="
  "="
  "=="
  "==="
  ">"
  ">="
  "<"
  "<="
  "||"
  "&&"
  "+"
  "++"
  "+="
  "-"
  "--"
  "-="
  "*"
  "*="
  "/"
  "/="
  "%"
  "%="
  "?."
  "?:"
  "!!"
  "is"
  "!is"
  "in"
  "!in"
  "as"
  "as?"
  ".."
  "..<"
  "->"
] @operator

[
  "("
  ")"
  "["
  "]"
  "{"
  "}"
] @punctuation.bracket

[
  "."
  ","
  ";"
  ":"
  "::"
] @punctuation.delimiter
