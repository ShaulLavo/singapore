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
(namespace_name) @namespace
(property_name) @property
(feature_name) @property

(attribute_selector (plain_value) @string)
(pseudo_element_selector "::" (tag_name) @attribute)
(pseudo_class_selector ":" (class_name) @attribute)
(attribute_name) @attribute

((property_name) @variable
 (#match? @variable "^--"))
((plain_value) @variable
 (#match? @variable "^--"))

(variable_name) @variable
(variable_value) @variable
(variable_identifier) @variable
(module_namespace) @variable
(each_statement (key) @variable)
(each_statement (value) @variable)
(for_statement (variable) @variable)
(argument_name) @variable

(module_access) @punctuation.special

(function_name) @function.builtin
((call_expression (function_name) @_fn (arguments (plain_value) @string.special))
 (#any-of? @_fn "url" "URL" "Url"))
(mixin_statement (name) @function)
(function_statement (name) @function)
(include_statement (identifier) @function)

(placeholder (name) @type)
(placeholder_selector (name) @type)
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
(keyframe_block (to) @keyword)
(keyframe_block (from) @keyword)
(important) @keyword
(use_statement "as" @keyword)
(use_statement "with" @keyword)
(forward_statement "as" @keyword)
(forward_statement "hide" @keyword)
(forward_statement "show" @keyword)
(forward_statement "with" @keyword)
(else_if_clause "if" @keyword)
(each_statement "in" @keyword)
(for_statement "from" @keyword)
(for_statement "through" @keyword)
(for_statement "to" @keyword)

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
