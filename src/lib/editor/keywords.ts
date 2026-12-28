// Keywords and common functions of the languages whose packages ship none.
import type { WordList } from "./languages";

const words = (list: string) => list.trim().split(/\s+/);

export const KEYWORDS: Record<WordList, string[]> = {
  php: words(`abstract and array as break callable case catch class clone const continue declare default
    do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile enum eval exit
    extends final finally fn for foreach function global goto if implements include include_once
    instanceof insteadof interface isset list match namespace new or print private protected public
    readonly require require_once return static switch throw trait try unset use var while xor yield
    true false null self parent string int float bool object mixed void never iterable
    array_column array_combine array_diff array_fill array_filter array_flip array_intersect
    array_key_exists array_key_first array_key_last array_keys array_map array_merge array_pop
    array_push array_reduce array_reverse array_search array_shift array_slice array_splice array_sum
    array_unique array_unshift array_values arsort asort basename ceil checkdate class_exists compact
    count date date_create define defined dirname error_log explode extract fclose file_exists
    file_get_contents file_put_contents filter_input filter_var floor fopen function_exists
    get_class header htmlentities htmlspecialchars htmlspecialchars_decode http_build_query
    implode in_array intval floatval strval is_array is_bool is_dir is_file is_int is_null
    is_numeric is_object is_string iterator_to_array json_decode json_encode krsort ksort lcfirst
    ltrim max mb_strlen mb_strpos mb_strtolower mb_strtoupper mb_substr md5 method_exists microtime
    min mkdir mt_rand nl2br number_format ob_get_clean ob_start parse_str parse_url password_hash
    password_verify preg_match preg_match_all preg_quote preg_replace preg_replace_callback
    preg_split print_r property_exists random_bytes random_int range rawurlencode realpath round
    rsort rtrim serialize session_start setcookie sha1 sort sprintf str_contains str_ends_with
    str_pad str_repeat str_replace str_split str_starts_with strip_tags stripos strlen strpos
    strrpos strstr strtolower strtotime strtoupper substr substr_count time trim uasort ucfirst
    ucwords uksort unlink unserialize urldecode urlencode usort var_dump var_export`),
  js: words(`async await break case catch class const continue debugger default delete do else export
    extends false finally for from function if import in instanceof let new null of return static
    super switch this throw true try typeof undefined var void while yield`),
  ts: words(`abstract any as async await bigint boolean break case catch class const continue declare
    default delete do else enum export extends false finally for from function if implements import
    in infer instanceof interface is keyof let namespace never new null number object of private
    protected public readonly return satisfies static string super switch symbol this throw true try
    type typeof undefined unknown var void while yield`),
  rust: words(`as async await break const continue crate dyn else enum extern false fn for if impl in
    let loop match mod move mut pub ref return self Self static struct super trait true type unsafe
    use where while bool char str u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128 isize f32 f64 String
    Vec Option Some None Result Ok Err Box println format vec assert assert_eq derive`),
  shell: words(`if then elif else fi for while until do done case esac in function select time return
    break continue exit export local readonly declare unset shift source echo printf read cd pwd test
    trap set exec eval mkdir rm cp mv cat grep sed awk find xargs sort uniq head tail chmod chown`),
  powershell: words(`begin break catch class continue data default do dynamicparam else elseif end enum
    exit filter finally for foreach from function hidden if in param process return static switch
    throw trap try until using while Write-Host Write-Output Write-Error Write-Warning Get-Content
    Set-Content Get-ChildItem Get-Item Set-Item New-Item Remove-Item Copy-Item Move-Item Test-Path
    Join-Path Split-Path Resolve-Path ForEach-Object Where-Object Select-Object Sort-Object
    Group-Object Measure-Object Invoke-WebRequest Invoke-RestMethod ConvertTo-Json ConvertFrom-Json
    Start-Process Stop-Process Get-Process Get-Date Get-Command Import-Module`),
  dockerfile: words(`FROM RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD
    STOPSIGNAL HEALTHCHECK SHELL`),
  css: words(`display position width height margin padding border color background font-size
    font-weight line-height text-align flex grid gap overflow transform transition animation`),
};
