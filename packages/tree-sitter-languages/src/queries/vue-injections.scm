; Vue top-level SFC script and style block injections.

((document
  (style_element
    (start_tag) @_start
    (raw_text) @injection.content))
  (#match? @_start "^<style(?:\\s+(?!lang\\s*=\\s*(?:\"\\s*[^\\s\"][^\"]*\"|'\\s*[^\\s'][^']*'|[^\\s\"'=<>`]+))[^\\s\"'>/=]+(?:\\s*=\\s*(?:\"[^\"]*\"|'[^']*'|[^\\s\"'=<>`]+))?)*\\s*/?>$")
  (#set! injection.language "css"))

((document
  (style_element
    (start_tag
      (attribute
        (attribute_name) @_lang
        [
          (quoted_attribute_value
            (attribute_value) @injection.language)
          (attribute_value) @injection.language
        ]))
    (raw_text) @injection.content))
  (#eq? @_lang "lang")
  (#match? @injection.language "\\S"))

((document
  (script_element
    (start_tag) @_start
    (raw_text) @injection.content))
  (#match? @_start "^<script(?:\\s+(?!lang\\s*=\\s*(?:\"\\s*[^\\s\"][^\"]*\"|'\\s*[^\\s'][^']*'|[^\\s\"'=<>`]+))[^\\s\"'>/=]+(?:\\s*=\\s*(?:\"[^\"]*\"|'[^']*'|[^\\s\"'=<>`]+))?)*\\s*/?>$")
  (#set! injection.language "javascript"))

((document
  (script_element
    (start_tag
      (attribute
        (attribute_name) @_lang
        [
          (quoted_attribute_value
            (attribute_value) @_js)
          (attribute_value) @_js
        ]))
    (raw_text) @injection.content))
  (#eq? @_lang "lang")
  (#any-of? @_js "js" "javascript" "jsx")
  (#set! injection.language "javascript"))

((document
  (script_element
    (start_tag
      (attribute
        (attribute_name) @_lang
        [
          (quoted_attribute_value
            (attribute_value) @_ts)
          (attribute_value) @_ts
        ]))
    (raw_text) @injection.content))
  (#eq? @_lang "lang")
  (#any-of? @_ts "ts" "typescript")
  (#set! injection.language "typescript"))

((document
  (script_element
    (start_tag
      (attribute
        (attribute_name) @_lang
        [
          (quoted_attribute_value
            (attribute_value) @_tsx)
          (attribute_value) @_tsx
        ]))
    (raw_text) @injection.content))
  (#eq? @_lang "lang")
  (#eq? @_tsx "tsx")
  (#set! injection.language "tsx"))
