; SCSS TextMate scope-compat pack (source.css.scss)

; Comments
((comment) @_c
 (#make-span! "comment.block.scss" @_c @_c "start" "0" @_c "end" "0")
 (#make-span! "punctuation.definition.comment.scss" @_c @_c "start" "0" @_c "start" "2")
 (#make-span! "punctuation.definition.comment.scss" @_c @_c "end" "-2" @_c "end" "0"))

((single_line_comment) @_c
 (#make-span! "comment.line.scss" @_c @_c "start" "0" @_c "end" "0")
 (#make-span! "punctuation.definition.comment.scss" @_c @_c "start" "0" @_c "start" "2"))

; Frames
(selectors) @meta.selector.css
(rule_set (block) @meta.property-list.scss)
(keyframe_block (block) @meta.property-list.scss)
(attribute_selector) @meta.attribute-selector.scss

; Selectors
(tag_name) @entity.name.tag.css
(universal_selector) @entity.name.tag.wildcard.scss
(nesting_selector) @entity.name.tag.reference.scss
(class_selector "." @entity.other.attribute-name.class.css @punctuation.definition.entity.css (class_name) @entity.other.attribute-name.class.css)
(class_selector (nesting_selector) (class_name) @entity.other.attribute-name.parent-selector-suffix.css)
(id_selector "#" @entity.other.attribute-name.id.css @punctuation.definition.entity.css (id_name) @entity.other.attribute-name.id.css)
(pseudo_class_selector ":" @entity.other.attribute-name.pseudo-class.css @punctuation.definition.entity.css (class_name) @entity.other.attribute-name.pseudo-class.css)
(pseudo_element_selector "::" @entity.other.attribute-name.pseudo-element.css @punctuation.definition.entity.css (tag_name) @entity.other.attribute-name.pseudo-element.css)
((pseudo_element_selector "::" (tag_name) @entity.other.attribute-name.pseudo-element.css) (#set! priority "20"))
(placeholder "%" @entity.other.attribute-name.placeholder.css @punctuation.definition.entity.css (name) @entity.other.attribute-name.placeholder.css)
(placeholder_selector "%" @entity.other.attribute-name.placeholder.css @punctuation.definition.entity.css (name) @entity.other.attribute-name.placeholder.css)
(attribute_selector (attribute_name) @entity.other.attribute-name.attribute.scss)
(attribute_selector "[" @punctuation.definition.attribute-selector.begin.bracket.square.scss)
(attribute_selector "]" @punctuation.definition.attribute-selector.end.bracket.square.scss)
(attribute_selector (plain_value) @string.unquoted.attribute-value.scss)
(namespace_name) @entity.name.namespace-prefix.scss

; Combinators & operators
(child_selector ">" @keyword.operator.css)
(adjacent_sibling_selector "+" @keyword.operator.css)
(sibling_selector "~" @keyword.operator.css)
["=" "~=" "|=" "^=" "$=" "*="] @keyword.operator.css
(binary_expression ["+" "-" "*" "/"] @keyword.operator.scss)
(binary_expression ["==" "!=" "<" "<=" ">" ">="] @keyword.operator.comparison.scss)
(binary_expression ["and" "or"] @keyword.operator.logical.scss)
(unary_expression "not" @keyword.operator.logical.scss)
(binary_query ["and" "or"] @keyword.operator.logical.scss)
(unary_query ["not" "only"] @keyword.operator.logical.scss)

; At-rules & control keywords
((import_statement "@import" @_at)
 (#make-span! "keyword.control.at-rule.import.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((media_statement "@media" @_at)
 (#make-span! "keyword.control.at-rule.media.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((keyframes_statement "@keyframes" @_at)
 (#make-span! "keyword.control.at-rule.keyframes.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((supports_statement "@supports" @_at)
 (#make-span! "keyword.control.at-rule.supports.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((charset_statement "@charset" @_at)
 (#make-span! "keyword.control.at-rule.charset.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((namespace_statement "@namespace" @_at)
 (#make-span! "keyword.control.at-rule.namespace.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((use_statement "@use" @_at)
 (#make-span! "keyword.control.at-rule.use.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((forward_statement "@forward" @_at)
 (#make-span! "keyword.control.at-rule.forward.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((mixin_statement "@mixin" @_at)
 (#make-span! "keyword.control.at-rule.mixin.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((include_statement "@include" @_at)
 (#make-span! "keyword.control.at-rule.include.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((extend_statement "@extend" @_at)
 (#make-span! "keyword.control.at-rule.extend.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((function_statement "@function" @_at)
 (#make-span! "keyword.control.at-rule.function.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((at_root_statement "@at-root" @_at)
 (#make-span! "keyword.control.at-rule.at-root.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((warn_statement "@warn" @_at)
 (#make-span! "keyword.control.warn.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((error_statement "@error" @_at)
 (#make-span! "keyword.control.at-rule.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((debug_statement "@debug" @_at)
 (#make-span! "keyword.control.at-rule.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((apply_statement "@apply" @_at)
 (#make-span! "keyword.control.at-rule.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((if_clause "@if" @_at)
 (#make-span! "keyword.control.if.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((else_if_clause "@else" @_at)
 (#make-span! "keyword.control.else.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((else_clause "@else" @_at)
 (#make-span! "keyword.control.else.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((each_statement "@each" @_at)
 (#make-span! "keyword.control.each.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((for_statement "@for" @_at)
 (#make-span! "keyword.control.for.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((while_statement "@while" @_at)
 (#make-span! "keyword.control.while.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((return_statement "@return" @_at)
 (#make-span! "keyword.control.return.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))
((at_keyword) @_at
 (#make-span! "keyword.control.at-rule.scss" @_at @_at "start" "0" @_at "end" "0")
 (#make-span! "punctuation.definition.keyword.scss" @_at @_at "start" "0" @_at "start" "1"))

(use_statement ["as" "with"] @keyword.control.operator.css.scss)
(forward_statement ["as" "hide" "show" "with"] @keyword.control.operator.css.scss)
(else_if_clause "if" @keyword.control.if.scss)
(each_statement "in" @keyword.control.operator.css.scss)
(for_statement ["from" "through" "to"] @keyword.control.operator.css.scss)

(keyframes_name) @variable.parameter.keyframe-list.css
(keyframe_block [(from) (to)] @entity.other.keyframe-offset.css)
(feature_name) @support.type.property-name.media.css
(keyword_query) @support.constant.media.css

; Variables, interpolation & module access
(variable_name) @variable.scss
(variable_value) @variable.scss
(variable_identifier) @variable.scss
(module_namespace) @variable.scss
(argument_name) @variable.scss
(each_statement (key) @variable.scss)
(each_statement (value) @variable.scss)
(for_statement (variable) @variable.scss)
(module_access) @punctuation.access.module.scss
((interpolation) @variable.interpolation.scss
 (#set! priority "25"))
((interpolation "#{" @punctuation.definition.interpolation.begin.bracket.curly.scss)
 (#set! priority "30"))
((interpolation "}" @punctuation.definition.interpolation.end.bracket.curly.scss)
 (#set! priority "30"))

; Declarations, properties, maps, flags
(declaration (property_name) @support.type.property-name.css)
((declaration (property_name) @variable.scss)
 (#starts-with? @variable.scss "--")
 (#set! priority "20"))
(declaration ":" @punctuation.separator.key-value.scss)
(declaration ";" @punctuation.terminator.rule.scss)
(declaration (plain_value) @support.constant.property-value.css)
((plain_value) @variable.scss
 (#starts-with? @variable.scss "--")
 (#set! priority "20"))
(map_entry (plain_value) @support.type.map.key.scss ":")
(map_entry ":" @punctuation.separator.key-value.scss)
(important) @keyword.other.important.scss
((important) @keyword.other.default.scss
 (#any-of? @keyword.other.default.scss "!default" "!global")
 (#set! priority "15"))
((important) @keyword.other.optional.scss
 (#eq? @keyword.other.optional.scss "!optional")
 (#set! priority "15"))

; Functions & mixins
(call_expression (function_name) @support.function.misc.scss)
(url_value) @variable.parameter.url.scss
((call_expression (function_name) @support.function.calc.css)
 (#any-of? @support.function.calc.css "calc" "min" "max" "clamp")
 (#set! priority "15"))
(mixin_statement (name) @entity.name.function.scss)
(function_statement (name) @entity.name.function.scss)
(include_statement (identifier) @entity.name.function.scss)
(arguments "(" @punctuation.definition.begin.bracket.round.scss)
(arguments ")" @punctuation.definition.end.bracket.round.scss)
(parameters "(" @punctuation.definition.parameters.begin.bracket.round.scss)
(parameters ")" @punctuation.definition.parameters.end.bracket.round.scss)

; Literals
((string_value) @_s
 (#starts-with? @_s "\"")
 (#make-span! "string.quoted.double.scss" @_s @_s "start" "0" @_s "end" "0")
 (#make-span! "punctuation.definition.string.begin.scss" @_s @_s "start" "0" @_s "start" "1")
 (#make-span! "punctuation.definition.string.end.scss" @_s @_s "end" "-1" @_s "end" "0"))
((string_value) @_s
 (#starts-with? @_s "'")
 (#make-span! "string.quoted.single.scss" @_s @_s "start" "0" @_s "end" "0")
 (#make-span! "punctuation.definition.string.begin.scss" @_s @_s "start" "0" @_s "start" "1")
 (#make-span! "punctuation.definition.string.end.scss" @_s @_s "end" "-1" @_s "end" "0"))

(color_value) @constant.other.color.rgb-value.hex.css
(color_value "#" @punctuation.definition.constant.css)
[(integer_value) (float_value)] @constant.numeric.css
(unit) @keyword.other.unit.css

; Punctuation
(block "{" @punctuation.section.property-list.begin.bracket.curly.scss)
(block "}" @punctuation.section.property-list.end.bracket.curly.scss)
(keyframe_block_list "{" @punctuation.section.keyframes.begin.scss)
(keyframe_block_list "}" @punctuation.section.keyframes.end.scss)
(feature_query "(" @punctuation.definition.media-query.begin.bracket.round.scss)
(feature_query ")" @punctuation.definition.media-query.end.bracket.round.scss)
(feature_query ":" @punctuation.separator.key-value.scss)
"," @punctuation.separator.delimiter.scss
";" @punctuation.terminator.rule.scss
