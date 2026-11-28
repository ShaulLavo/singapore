; Highlight queries for panicinc/tree-sitter-objcpp (composed with tree-sitter-c).

; C++ and Objective-C++ functions and methods

(call_expression
  function: (qualified_identifier
    name: (identifier) @function))

(template_function
  name: (identifier) @function)

(template_method
  name: (field_identifier) @function.method)

(function_declarator
  declarator: (qualified_identifier
    name: (identifier) @function))

(function_declarator
  declarator: (field_identifier) @function.method)

(destructor_name
  (identifier) @function.method)

; Namespaces and types

(namespace_identifier) @namespace
(namespace_definition
  name: (identifier) @namespace)

(class_specifier
  name: (type_identifier) @type.definition)

(type_parameter_declaration
  (type_identifier) @type.parameter)

(auto) @type.builtin
(decltype) @keyword

; C++ keywords

[
  "catch"
  "class"
  "co_await"
  "co_return"
  "co_yield"
  "concept"
  "consteval"
  "constexpr"
  "constinit"
  "delete"
  "explicit"
  "final"
  "friend"
  "mutable"
  "namespace"
  "new"
  "noexcept"
  "operator"
  "override"
  "private"
  "protected"
  "public"
  "requires"
  "static_assert"
  "template"
  "throw"
  "try"
  "typename"
  "using"
  "virtual"
] @keyword

[
  "and"
  "and_eq"
  "bitand"
  "bitor"
  "compl"
  "not"
  "not_eq"
  "or"
  "or_eq"
  "xor"
  "xor_eq"
] @keyword.operator

; C++ literals and builtins

(this) @variable.builtin
(nullptr) @constant.builtin
(raw_string_literal) @string

; Objective-C declarations, keywords, and literals

(preproc_import
  "#import" @keyword.import)

(module_import
  "@import" @keyword.import)

[
  "@autoreleasepool"
  "@catch"
  "@class"
  "@compatibility_alias"
  "@defs"
  "@dynamic"
  "@encode"
  "@end"
  "@finally"
  "@implementation"
  "@interface"
  "@property"
  "@protocol"
  "@selector"
  "@synchronized"
  "@synthesize"
  "@throw"
  "@try"
  "in"
  "oneway"
  "typeof"
  "__typeof"
  "__typeof__"
] @keyword

(class_interface
  name: (identifier) @type.definition)

(class_implementation
  name: (identifier) @type.definition)

(superclass_reference
  name: (identifier) @type)

(category_interface
  name: (identifier) @type)

(category_implementation
  name: (identifier) @type)

(protocol_declaration
  name: (identifier) @type.definition)

(class_forward_declaration
  (identifier) @type)

(protocol_forward_declaration
  (identifier) @type)

(method_declaration
  selector: (identifier) @function.method)

(method_definition
  selector: (identifier) @function.method)

(keyword_declarator
  keyword: (identifier) @function.method)

(keyword_argument
  keyword: (identifier) @function.method)

(message_expression
  selector: (identifier) @function.method)

(synthesize_property
  (identifier) @property)

(availability_attribute_specifier) @attribute

[
  (self)
  (super)
] @variable.builtin

[
  (nil)
  (YES)
  (NO)
] @constant.builtin

[
  (id)
  (Class)
] @type.builtin

(string_expression) @string
