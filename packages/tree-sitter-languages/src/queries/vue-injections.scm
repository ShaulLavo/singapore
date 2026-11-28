; Vue embedded script, style, and template expression injections.

((style_element
  (start_tag) @_start
  (raw_text) @injection.content)
  (#match? @_start "^<style(?:\\s+(?!lang\\s*=\\s*(?:\"\\s*[^\\s\"][^\"]*\"|'\\s*[^\\s'][^']*'|[^\\s\"'=<>`]+))[^\\s\"'>/=]+(?:\\s*=\\s*(?:\"[^\"]*\"|'[^']*'|[^\\s\"'=<>`]+))?)*\\s*/?>$")
  (#set! injection.language "css"))

((style_element
  (start_tag
    (attribute
      (attribute_name) @_lang
      [
        (quoted_attribute_value
          (attribute_value) @injection.language)
        (attribute_value) @injection.language
      ]))
  (raw_text) @injection.content)
  (#eq? @_lang "lang")
  (#match? @injection.language "\\S"))

((script_element
  (start_tag) @_start
  (raw_text) @injection.content)
  (#match? @_start "^<script(?:\\s+(?!lang\\s*=\\s*(?:\"\\s*[^\\s\"][^\"]*\"|'\\s*[^\\s'][^']*'|[^\\s\"'=<>`]+))[^\\s\"'>/=]+(?:\\s*=\\s*(?:\"[^\"]*\"|'[^']*'|[^\\s\"'=<>`]+))?)*\\s*/?>$")
  (#set! injection.language "javascript"))

((script_element
  (start_tag
    (attribute
      (attribute_name) @_lang
      [
        (quoted_attribute_value
          (attribute_value) @_js)
        (attribute_value) @_js
      ]))
  (raw_text) @injection.content)
  (#eq? @_lang "lang")
  (#any-of? @_js "js" "javascript" "jsx")
  (#set! injection.language "javascript"))

((script_element
  (start_tag
    (attribute
      (attribute_name) @_lang
      [
        (quoted_attribute_value
          (attribute_value) @_ts)
        (attribute_value) @_ts
      ]))
  (raw_text) @injection.content)
  (#eq? @_lang "lang")
  (#any-of? @_ts "ts" "typescript")
  (#set! injection.language "typescript"))

((script_element
  (start_tag
    (attribute
      (attribute_name) @_lang
      [
        (quoted_attribute_value
          (attribute_value) @_tsx)
        (attribute_value) @_tsx
      ]))
  (raw_text) @injection.content)
  (#eq? @_lang "lang")
  (#eq? @_tsx "tsx")
  (#set! injection.language "tsx"))

((interpolation
  (raw_text) @injection.content)
  (#not-match? @injection.content "&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);")
  (#set! injection.language "typescript"))

((directive_attribute
  (directive_name) @_directive
  [
    (quoted_attribute_value
      (attribute_value) @injection.content)
    (attribute_value) @injection.content
  ])
  (#not-any-of? @_directive "v-for" "v-slot")
  (#not-match? @injection.content "&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);")
  (#set! injection.language "typescript"))

((directive_attribute
  .
  [":" "." "@"]
  [
    (quoted_attribute_value
      (attribute_value) @injection.content)
    (attribute_value) @injection.content
  ])
  (#not-match? @injection.content "&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);")
  (#set! injection.language "typescript"))
