const captures = import.meta.glob<string>('../../../assets/screenshots/*.png', {
  eager: true,
  import: 'default',
})

/** The built URL of a screenshot in /assets/screenshots, by file name. */
export function capture(name: string) {
  return captures['../../../assets/screenshots/' + name + '.png']
}
