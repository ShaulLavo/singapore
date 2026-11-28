; Adapted from serenadeai/tree-sitter-scss (MIT) with SCSS variable, comment, and at-rule highlights.

(comment) @comment
(single_line_comment) @comment

(tag_name) @tag
(nesting_selector) @tag
(universal_selector) @tag

[
  "~"
  ">"
  "+"
  "-"
  "*"
  "/"
  "="
  "^="
  "|="
  "~="
  "$="
  "*="
  "=="
  "!="
  "<"
  "<="
  ">="
  "and"
  "or"
  "not"
  "only"
] @operator

(class_name) @attribute
(id_name) @attribute
(namespace_name) @tag
(property_name) @string.special.key
(feature_name) @string.special.key

(attribute_selector (plain_value) @string)
(pseudo_element_selector (tag_name) @attribute)
(pseudo_class_selector (class_name) @attribute)
(attribute_name) @attribute

((property_name) @variable.parameter
 (#match? @variable.parameter "^--"))
((plain_value) @variable.parameter
 (#match? @variable.parameter "^--"))

(variable_name) @variable.parameter
(variable_value) @variable.parameter
(each_statement (key) @variable.parameter)
(each_statement (value) @variable.parameter)
(for_statement (variable) @variable.parameter)
(argument_name) @variable.parameter

(function_name) @function
(mixin_statement (name) @function)
(function_statement (name) @function)
(include_statement (identifier) @function)

(placeholder (name) @type)
(keyframes_name) @type

[
  "@media"
  "@import"
  "@charset"
  "@namespace"
  "@supports"
  "@keyframes"
  "@use"
  "@forward"
  "@apply"
  "@mixin"
  "@include"
  "@extend"
  "@if"
  "@else"
  "@each"
  "@for"
  "@while"
  "@function"
  "@return"
  "@at-root"
  "@error"
  "@warn"
  "@debug"
] @keyword

(at_keyword) @keyword
(to) @keyword
(from) @keyword
(important) @keyword
(else_if_clause "if" @keyword)
(each_statement "in" @keyword)
(for_statement "from" @keyword "through" @keyword)

(string_value) @string
(color_value) @constant

(integer_value) @number
(float_value) @number
(unit) @type

(id_selector "#" @punctuation.delimiter)

[
  ","
  "."
  ":"
  "::"
  ";"
  "%"
] @punctuation.delimiter

[
  "{"
  "}"
  "("
  ")"
  "["
  "]"
] @punctuation.bracket
